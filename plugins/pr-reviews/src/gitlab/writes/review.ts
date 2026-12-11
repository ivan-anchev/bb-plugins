// The reader's pending review on a merge request, which GitLab keeps as their draft notes: submitted
// as a comment or a request for changes in one publish, as an approval of the head the reader viewed
// and then a publish, or discarded draft by draft.
import { z } from "zod";
import type { ReviewSubmission } from "../../comments/review-schema.ts";
import type { Repo } from "../../forge/repo.ts";
import { restEndpoint, type Segment } from "../endpoint.ts";
import { allPages, gitlabProject, glabWrite } from "../glab-api.ts";
import type { WriteWords } from "../glab-refusal.ts";
import { mrSegments } from "../merge-request.ts";
import { refuseQuickActions } from "./quick-actions.ts";

/**
 * Publishes every draft the reader has on the merge request, as GitLab's own Submit review does, with
 * `body` as the review's summary ("" for none). A comment marks the reader reviewed, a request for
 * changes records it; GitLab records that only for a listed reviewer, so only one is offered it
 * (discussions/to-comments.ts). An approval goes first, carrying the head the reader viewed, so GitLab refuses
 * it once a push has moved the head, before anything is published.
 */
export async function submitReview(repo: Repo, number: number, { reviewId, event, body, headSha }: ReviewSubmission): Promise<void> {
  refuseQuickActions(body);
  const { host, path } = gitlabProject(repo);
  const mr = mrSegments(path, number);
  const summary = body === "" ? {} : { note: body };
  switch (event) {
    case "COMMENT":
      return publish(host, mr, { ...summary, reviewer_state: "reviewed" });
    case "REQUEST_CHANGES":
      return publish(host, mr, { ...summary, reviewer_state: "requested_changes" });
    case "APPROVE":
      await glabWrite(host, { method: "POST", endpoint: restEndpoint([...mr, "approve"]), body: { sha: headSha } }, ignoreAnswer);
      if (reviewId === null && body === "") return;
      return publish(host, mr, summary, AFTER_APPROVAL);
    default:
      return event satisfies never;
  }
}

/** Deletes every draft the reader has on the merge request, one by one. */
export async function discardReview(repo: Repo, number: number): Promise<void> {
  const { host, path } = gitlabProject(repo);
  const mr = mrSegments(path, number);
  const drafts = await allPages(host, [...mr, "draft_notes"], {}, draftSchema);
  for (const draft of drafts) {
    await glabWrite(host, { method: "DELETE", endpoint: restEndpoint([...mr, "draft_notes", draft.id]) }, ignoreAnswer, DISCARD);
  }
}

const publish = (host: string, mr: Segment[], body: object, words?: WriteWords) =>
  glabWrite(host, { method: "POST", endpoint: restEndpoint([...mr, "draft_notes", "bulk_publish"]), body }, ignoreAnswer, words);

// The approval stands whatever the publish after it does.
const AFTER_APPROVAL: WriteWords = {
  unsure: "Approved. GitLab didn't answer in time as it published your comments, so they may have been published anyway. Refresh to check before submitting them.",
  refused: (words) => `Approved. Your comments were not published: ${words.replace(/\.$/, "")}. Submit them as a comment.`,
};

const DISCARD: WriteWords = { unsure: "GitLab didn't answer in time, so discarding a draft may have happened anyway. Refresh to see what is left of your review." };

const draftSchema = z.object({ id: z.number().int() });

// A write whose answer says nothing the reader needs: GitLab has it.
const ignoreAnswer = (): void => {};
