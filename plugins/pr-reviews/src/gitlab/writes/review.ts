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
import { notPublishedWords, outcomeWords, uncheckedWords, unsureWords } from "./review-outcome.ts";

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
 * What a submission came to once its bulk_publish was sent. GitLab may have posted the summary
 * whatever followed, short of refusing the publish outright, so from here the summary counts as
 * sent: the result tells the form to clear it, and anything short of the whole review is the
 * result's caveat, a publish no one can tell of or a read back that failed included. Only a
 * publish GitLab refused with every draft still a draft published nothing, so it alone is refused,
 * and the reader keeps the summary to send again.
 */
async function settlePublish(host: string, mr: Segment[], published: WriteOutcome<void>, sent: SentReview): Promise<ReviewSubmitted> {
  const approved = sent.event === "APPROVE";
  // why no read-back of a publish whose outcome no one can tell (it didn't answer in time, or a
  // gateway or a proxy answered for it): GitLab may still be publishing, so drafts it still lists
  // say nothing of what it will do.
  if (published.kind === "unsure") return summarySent(unsureWords(approved));
  let readBack: ReadBack;
  try {
    readBack = await readBackPublish(host, mr, published, sent);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    // A publish GitLab refused that can't be read back may still have published some of it.
    return summarySent(published.kind === "refused" ? unsureWords(approved) : uncheckedWords(approved, error.message));
  }
  if (readBack.kind === "nothingPublished") throw new Refusal({ code: "invalid", message: readBack.words });
  return readBack.caveat === null ? REVIEW_TAKEN : summarySent(readBack.caveat);
}

/** What reading back an answered publish found: it published nothing, in these words; or it published, with a caveat when not all of the review. */
type ReadBack = { kind: "nothingPublished"; words: string } | { kind: "published"; caveat: string | null };

/** Reads back what GitLab did with a publish it answered. A failed read is the refusal it throws. */
async function readBackPublish(host: string, mr: Segment[], published: Exclude<WriteOutcome<void>, { kind: "unsure" }>, { event, shown, summary }: SentReview): Promise<ReadBack> {
  const approved = event === "APPROVE";
  const failure = published.kind === "refused" ? published.refusal.message : null;
  // why no read with no drafts: none can be left, and a publish GitLab refused then had only the
  // summary and the verdict to take, which it refused.
  const left = shown.length === 0 ? 0 : (await readDraftNotes(host, mr)).filter((draft) => shown.includes(draft.id)).length;
  if (failure !== null && left === shown.length) return { kind: "nothingPublished", words: notPublishedWords(approved, shown.length, failure) };
  const words = outcomeWords({ approved, submitted: shown.length, left, failure, summary });
  if (words !== null || event !== "REQUEST_CHANGES") return { kind: "published", caveat: words };
  return { kind: "published", caveat: await changesUnrecorded(host, mr, shown.length) };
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
 * Reads back the reader's state as a reviewer, since GitLab answers a request for changes it didn't
 * record as if it had: null once it is recorded, or words saying it isn't.
 */
async function changesUnrecorded(host: string, mr: Segment[], published: number): Promise<string | null> {
  const [{ username }, reviewers] = await Promise.all([glabApi(host, ["user"], userSchema.parse), allPages(host, [...mr, "reviewers"], {}, reviewerSchema)]);
  const state = reviewers.find((reviewer) => reviewer.user.username === username)?.state ?? "not a reviewer";
  if (state === "requested_changes") return null;
  const comments = published > 0 ? "Your comments were published, but " : "";
  return `${comments}GitLab didn't record your request for changes: it lists you as ${state.replaceAll("_", " ")}. Request changes on GitLab.`;
}

const userSchema = z.object({ username: z.string() });
const reviewerSchema = z.object({ user: userSchema, state: z.string() });

const sameIds = (ids: readonly number[], shown: readonly number[]) => ids.length === shown.length && ids.every((id) => shown.includes(id));

const draftsChanged = () => new Refusal({ code: "conflict", message: "Your drafts on GitLab changed since the page read them. Refresh to see them, then submit." });

const DISCARD = "GitLab didn't confirm discarding a draft, so it may have happened anyway. Refresh to see what is left of your review.";

// A write whose answer says nothing the reader needs: GitLab has it.
const ignoreAnswer = (): void => {};
