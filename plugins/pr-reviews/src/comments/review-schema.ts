// The reader's own review of a PR: whether they wrote the PR, the pending review they are writing,
// how they may submit it, and a submission. Pure zod, shared by the server and the app.
import { z } from "zod";
import { GITHUB_BODY_LIMIT } from "./comment-schema.ts";

/** How a pending review is submitted, in GitHub's words. */
export const reviewEventSchema = z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]);
export type ReviewEvent = z.infer<typeof reviewEventSchema>;

/**
 * `author`: the reader wrote the PR, so they comment rather than review. `pendingReviewId`: the
 * reader's pending review, which the forge keeps unpublished until they submit it; null for none.
 * GitHub allows one per reader per PR, and shows it to no one else; on GitLab it is the reader's
 * draft notes. `events`: how the reader may submit a review, as their forge allows them, in
 * reviewEventSchema's order.
 */
export const viewerReviewSchema = z.object({ author: z.boolean(), pendingReviewId: z.string().nullable(), events: z.array(reviewEventSchema).min(1) });
export type ViewerReview = z.infer<typeof viewerReviewSchema>;

/**
 * A review as the reader submits it: their pending review (`reviewId`), or a new review (null);
 * `event`; its summary (`body`, "" for none); and `headSha`, the head the reader viewed, which an
 * approval on GitLab carries so that a push since refuses it. GitHub ignores it.
 */
export const reviewSubmissionSchema = z.object({ reviewId: z.string().nullable(), event: reviewEventSchema, body: z.string().max(GITHUB_BODY_LIMIT), headSha: z.string() });
export type ReviewSubmission = z.infer<typeof reviewSubmissionSchema>;

/**
 * What the forge did with a submitted review. `taken`: all of it. `summarySent`: the forge was sent
 * the review, summary and all, and took it, or may have, but not all of it, or not confirmably, and
 * `caveat` says what. Once GitLab may have acted on the publish (it answered, or no one can tell
 * whether it did, as after a 5xx or a timeout), the summary counts as sent, since sending it again
 * could post it twice: the reader's form moves it out of the box, where they can put it back. `left`:
 * each pending review the submission may have left, the handle the comments read gives it (null for
 * none), so the form keeps the caveat while the read shows one of them and drops it once the drafts
 * move on. A submission refused with every draft still a draft (a refusal before the publish, or one
 * to it) is a refusal instead, and the form keeps the reader's summary to send again. GitHub takes a
 * review whole.
 */
export const reviewSubmittedSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("taken") }),
  z.object({ kind: z.literal("summarySent"), caveat: z.string(), left: z.array(z.string().nullable()).min(1) }),
]);
export type ReviewSubmitted = z.infer<typeof reviewSubmittedSchema>;

/** A review the forge took whole. */
export const REVIEW_TAKEN: ReviewSubmitted = { kind: "taken" };
