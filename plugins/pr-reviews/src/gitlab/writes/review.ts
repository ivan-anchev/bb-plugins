// The reader's pending review on a merge request, which GitLab keeps as their draft notes: submitted
// as a comment or a request for changes in one publish, as an approval of the head the reader viewed
// and then a publish, or discarded draft by draft. Every write acts on the drafts the page showed
// the reader (draft-set.ts), and what GitLab did is read back before the reader is told.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { REVIEW_TAKEN, type ReviewEvent, type ReviewSubmission, type ReviewSubmitted } from "../../comments/review-schema.ts";
import type { Repo } from "../../forge/repo.ts";
import { commitShaSchema } from "../commit-sha.ts";
import { readDraftNotes } from "../discussions/draft-notes.ts";
import { draftIdsOf } from "../draft-set.ts";
import { restEndpoint, type Segment } from "../endpoint.ts";
import { allPages, gitlabProject, glabApi, glabWrite, glabWriteOutcome, type WriteOutcome } from "../glab-api.ts";
import { mrSegments } from "../merge-request.ts";
import { refuseQuickActionDrafts } from "./quick-actions.ts";
import { draftsKeptWords, notPublishedWords, partlyPublishedWords, restRefusedWords, uncheckedWords, unrecordedWords, unsureWords } from "./review-outcome.ts";

/**
 * Publishes the reader's drafts, as GitLab's own Submit review does, with `body` as the review's
 * summary ("" for none; the RPC checked it for quick actions). A comment marks the reader reviewed;
 * a request for changes records it, which is read back, since GitLab answers one it didn't record
 * as if it had. An approval goes first, carrying the head the reader viewed, so GitLab refuses it
 * once a push has moved the head, before anything is published.
 *
 * GitLab publishes every draft the reader has, so before any write the drafts are read again: a
 * set that changed since the page read it, or a draft GitLab would run as a quick action, refuses
 * the whole submission. A draft edited elsewhere between that read and the publish is the reader's
 * own text on GitLab, not anything bb wrote, and is left to GitLab. Once the publish is sent,
 * settlePublish alone decides what the submission came to.
 */
export async function submitReview(repo: Repo, number: number, { reviewId, event, body, headSha }: ReviewSubmission): Promise<ReviewSubmitted> {
  const { host, path } = gitlabProject(repo);
  const mr = mrSegments(path, number);
  const shown = draftIdsOf(reviewId);
  const drafts = await readDraftNotes(host, mr);
  if (!sameIds(drafts.map((draft) => draft.id), shown)) throw draftsChanged();
  refuseQuickActionDrafts(drafts);
  const summary = body === "" ? {} : { note: body };
  if (event === "APPROVE") {
    const sha = commitShaSchema.safeParse(headSha);
    if (!sha.success) throw new Refusal({ code: "invalid", message: "That isn't a commit's full sha." });
    await glabWrite(host, { method: "POST", endpoint: restEndpoint([...mr, "approve"]), body: { sha: sha.data } }, ignoreAnswer);
    if (shown.length === 0 && body === "") return REVIEW_TAKEN;
  }
  const published = await glabWriteOutcome(host, { method: "POST", endpoint: restEndpoint([...mr, "draft_notes", "bulk_publish"]), body: { ...summary, ...REVIEWER_STATE[event] } }, ignoreAnswer);
  return settlePublish(host, mr, published, { event, shown, summary: body !== "" });
}

/** A submission whose publish was sent: its event, the drafts it published, and whether it had a summary. */
type SentReview = { event: ReviewEvent; shown: readonly number[]; summary: boolean };

/**
 * What a submission came to once its bulk_publish was sent, the one place that decides it, from
 * facts alone: whether GitLab answered, refused (a 4xx, given before it acts) or left it unsure, how
 * many drafts are left, the event, and the reader's state as a reviewer. GitLab may have posted the
 * summary whatever followed, short of refusing the publish with every draft still a draft, so from
 * here the summary counts as sent: the result tells the form to clear it, and anything short of the
 * whole review is the result's caveat, a read back that failed included. Only that refusal published
 * nothing, so it alone is refused, and the reader keeps the summary to send again.
 */
async function settlePublish(host: string, mr: Segment[], published: WriteOutcome<void>, { event, shown, summary }: SentReview): Promise<ReviewSubmitted> {
  const approved = event === "APPROVE";
  // why no read-back of a publish whose outcome no one can tell: GitLab may still be publishing, so
  // drafts it still lists say nothing of what it will do.
  if (published.kind === "unsure") return summarySent(unsureWords(approved));
  const left = await readBack(() => draftsLeft(host, mr, shown));
  if (published.kind === "refused") {
    const said = published.refusal.message;
    // A refused publish whose drafts can't be read back may still have published some of them.
    if (left.kind === "failed") return summarySent(unsureWords(approved));
    if (left.value === shown.length) throw new Refusal({ code: "invalid", message: notPublishedWords(approved, shown.length, said) });
    return summarySent(left.value > 0 ? partlyPublishedWords(approved, shown.length, left.value, said) : restRefusedWords(approved, said, summary));
  }
  if (left.kind === "failed") return summarySent(uncheckedWords(approved, left.message));
  if (left.value > 0) return summarySent(draftsKeptWords(approved, shown.length, left.value));
  if (event !== "REQUEST_CHANGES") return REVIEW_TAKEN;
  const state = await readBack(() => reviewerState(host, mr));
  if (state.kind === "failed") return summarySent(uncheckedWords(approved, state.message));
  return state.value === "requested_changes" ? REVIEW_TAKEN : summarySent(unrecordedWords(shown.length, state.value));
}

/** What a read after the publish found, or the words of its failure. */
type ReadBack<T> = { kind: "read"; value: T } | { kind: "failed"; message: string };

/** Runs a read after the publish, its refusal returned as its failure, since what was sent stands whatever the read says. */
async function readBack<T>(read: () => Promise<T>): Promise<ReadBack<T>> {
  try {
    return { kind: "read", value: await read() };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { kind: "failed", message: error.message };
  }
}

/** How many of the `shown` drafts are still drafts. With none shown none can be, so nothing is read. */
async function draftsLeft(host: string, mr: Segment[], shown: readonly number[]): Promise<number> {
  if (shown.length === 0) return 0;
  return (await readDraftNotes(host, mr)).filter((draft) => shown.includes(draft.id)).length;
}

/** A submission GitLab took the summary of, or may have, with `caveat` saying what else it didn't take or confirm. */
const summarySent = (caveat: string): ReviewSubmitted => ({ kind: "summarySent", caveat });

/** Deletes the drafts the reader confirmed discarding, `reviewId`'s, one by one; a draft written since stays. */
export async function discardReview(repo: Repo, number: number, reviewId: string): Promise<void> {
  const { host, path } = gitlabProject(repo);
  const mr = mrSegments(path, number);
  for (const id of draftIdsOf(reviewId)) {
    await glabWrite(host, { method: "DELETE", endpoint: restEndpoint([...mr, "draft_notes", id]) }, ignoreAnswer, DISCARD);
  }
}

// An approval is recorded by the approve call itself, so its publish sets no reviewer state.
const REVIEWER_STATE = {
  COMMENT: { reviewer_state: "reviewed" },
  REQUEST_CHANGES: { reviewer_state: "requested_changes" },
  APPROVE: {},
} as const satisfies Record<ReviewEvent, object>;

/**
 * The reader's state as GitLab lists them among the merge request's reviewers ("not a reviewer" when
 * it doesn't), read back since GitLab answers a request for changes it didn't record as if it had.
 */
async function reviewerState(host: string, mr: Segment[]): Promise<string> {
  const [{ username }, reviewers] = await Promise.all([glabApi(host, ["user"], userSchema.parse), allPages(host, [...mr, "reviewers"], {}, reviewerSchema)]);
  return reviewers.find((reviewer) => reviewer.user.username === username)?.state ?? "not a reviewer";
}

const userSchema = z.object({ username: z.string() });
const reviewerSchema = z.object({ user: userSchema, state: z.string() });

const sameIds = (ids: readonly number[], shown: readonly number[]) => ids.length === shown.length && ids.every((id) => shown.includes(id));

const draftsChanged = () => new Refusal({ code: "conflict", message: "Your drafts on GitLab changed since the page read them. Refresh to see them, then submit." });

const DISCARD = "GitLab didn't confirm discarding a draft, so it may have happened anyway. Refresh to see what is left of your review.";

// A write whose answer says nothing the reader needs: GitLab has it.
const ignoreAnswer = (): void => {};
