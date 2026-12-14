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
import { allPages, gitlabProject, glabApi, glabWrite, glabWriteOutcome } from "../glab-api.ts";
import { mrSegments } from "../merge-request.ts";
import { refuseQuickActionDrafts } from "./quick-actions.ts";
import { outcomeWords, unsureWords } from "./review-outcome.ts";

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
 * own text on GitLab, not anything bb wrote, and is left to GitLab.
 *
 * A publish that took every draft but not all of the review, or one GitLab didn't confirm, may
 * have taken the pending review: its words are the result's caveat, which the reader keeps, and
 * the summary is the reader's still. A confirmed publish whose request for changes GitLab didn't
 * record took the summary, drafts or none, so the result says the reader no longer holds it.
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
  const approved = event === "APPROVE";
  const published = await glabWriteOutcome(host, { method: "POST", endpoint: restEndpoint([...mr, "draft_notes", "bulk_publish"]), body: { ...summary, ...REVIEWER_STATE[event] } }, ignoreAnswer);
  // why no read-back of a publish whose outcome no one can tell (it didn't answer in time, or a
  // gateway or a proxy answered for it): GitLab may still be publishing, so drafts it still lists
  // say nothing of what it will do.
  if (published.kind === "unsure") return summaryHeld(shown, unsureWords(approved));
  const failure = published.kind === "refused" ? published.refusal.message : null;
  const left = (await readDraftNotes(host, mr)).filter((draft) => shown.includes(draft.id)).length;
  const words = outcomeWords({ approved, submitted: shown.length, left, failure, summary: body !== "" });
  // GitLab published every draft, so the pending review is gone, and then refused the rest.
  if (words !== null && left === 0) return summaryHeld(shown, words);
  if (words !== null) throw new Refusal({ code: "invalid", message: words });
  // GitLab published the drafts and the summary, but maybe not the verdict.
  const unrecorded = event === "REQUEST_CHANGES" ? await changesUnrecorded(host, mr, shown.length) : null;
  return unrecorded === null ? REVIEW_TAKEN : { kind: "summarySent", caveat: unrecorded };
}

/**
 * A publish that took the reader's drafts, or may have, but not their summary: the result, with
 * `caveat`, since their pending review may be gone and the form must keep the caveat past it. With
 * no drafts nothing pending can go, and the caveat refuses the review.
 */
function summaryHeld(shown: readonly number[], caveat: string): ReviewSubmitted {
  if (shown.length === 0) throw new Refusal({ code: "invalid", message: caveat });
  return { kind: "summaryHeld", caveat };
}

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
