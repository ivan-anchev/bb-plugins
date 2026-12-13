// The reader's pending review on a merge request, which GitLab keeps as their draft notes: submitted
// as a comment or a request for changes in one publish, as an approval of the head the reader viewed
// and then a publish, or discarded draft by draft. Every write acts on the drafts the page showed
// the reader (draft-set.ts), and what GitLab did is read back before the reader is told.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ReviewEvent, ReviewSubmission } from "../../comments/review-schema.ts";
import type { Repo } from "../../forge/repo.ts";
import { commitShaSchema } from "../commit-sha.ts";
import { draftIdsOf } from "../draft-set.ts";
import { restEndpoint, type Segment } from "../endpoint.ts";
import { allPages, gitlabProject, glabApi, glabWrite } from "../glab-api.ts";
import type { WriteWords } from "../glab-refusal.ts";
import { mrSegments } from "../merge-request.ts";
import { refuseQuickActionDrafts } from "./quick-actions.ts";
import { outcomeWords } from "./review-outcome.ts";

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
 */
export async function submitReview(repo: Repo, number: number, { reviewId, event, body, headSha }: ReviewSubmission): Promise<void> {
  const { host, path } = gitlabProject(repo);
  const mr = mrSegments(path, number);
  const shown = draftIdsOf(reviewId);
  const drafts = await draftsOf(host, mr);
  if (!sameIds(drafts.map((draft) => draft.id), shown)) throw draftsChanged();
  refuseQuickActionDrafts(drafts);
  const summary = body === "" ? {} : { note: body };
  if (event === "APPROVE") {
    const sha = commitShaSchema.safeParse(headSha);
    if (!sha.success) throw new Refusal({ code: "invalid", message: "That isn't a commit's full sha." });
    await glabWrite(host, { method: "POST", endpoint: restEndpoint([...mr, "approve"]), body: { sha: sha.data } }, ignoreAnswer);
    if (shown.length === 0 && body === "") return;
  }
  const failure = await publish(host, mr, { ...summary, ...REVIEWER_STATE[event] });
  const left = (await draftsOf(host, mr)).filter((draft) => shown.includes(draft.id)).length;
  const words = outcomeWords({ approved: event === "APPROVE", submitted: shown.length, left, failure, summary: body !== "" });
  if (words !== null) throw new Refusal({ code: "invalid", message: words });
  if (event === "REQUEST_CHANGES") await confirmChangesRequested(host, mr, shown.length);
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

/** Publishes the drafts and the summary: null when GitLab said it did, else its words or that it didn't answer, which the caller reconciles. Never sent twice. */
async function publish(host: string, mr: Segment[], body: object): Promise<string | null> {
  try {
    await glabWrite(host, { method: "POST", endpoint: restEndpoint([...mr, "draft_notes", "bulk_publish"]), body }, ignoreAnswer, PUBLISH);
    return null;
  } catch (error) {
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

const PUBLISH: WriteWords = { unsure: "GitLab didn't answer in time" };

/** Reads back the reader's state as a reviewer: GitLab answers a request for changes it didn't record as if it had. */
async function confirmChangesRequested(host: string, mr: Segment[], published: number): Promise<void> {
  const [{ username }, reviewers] = await Promise.all([glabApi(host, ["user"], userSchema.parse), glabApi(host, [restEndpoint([...mr, "reviewers"])], reviewersSchema.parse)]);
  const state = reviewers.find((reviewer) => reviewer.user.username === username)?.state ?? "not a reviewer";
  if (state === "requested_changes") return;
  const comments = published > 0 ? "Your comments were published, but " : "";
  throw new Refusal({ code: "invalid", message: `${comments}GitLab didn't record your request for changes: it lists you as ${state.replaceAll("_", " ")}. Request changes on GitLab.` });
}

const userSchema = z.object({ username: z.string() });
const reviewersSchema = z.array(z.object({ user: userSchema, state: z.string() }));

const draftSchema = z.object({ id: z.number().int(), note: z.string() });

const draftsOf = (host: string, mr: Segment[]) => allPages(host, [...mr, "draft_notes"], {}, draftSchema);

const sameIds = (ids: readonly number[], shown: readonly number[]) => ids.length === shown.length && ids.every((id) => shown.includes(id));

const draftsChanged = () => new Refusal({ code: "conflict", message: "Your drafts on GitLab changed since the page read them. Refresh to see them, then submit." });

const DISCARD: WriteWords = { unsure: "GitLab didn't answer in time, so discarding a draft may have happened anyway. Refresh to see what is left of your review." };

// A write whose answer says nothing the reader needs: GitLab has it.
const ignoreAnswer = (): void => {};
