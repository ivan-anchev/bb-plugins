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
 * What the forge did with a submitted review: took all of it (`caveat` null), or took the pending
 * review's comments, or may have, but not all of the review: the words say what, and the reader
 * still holds the summary. The pending review may be gone either way, so the reader's form keeps
 * them once the comments read drops it. GitHub takes a review whole; GitLab publishes the drafts
 * before it posts the summary, and a publish it didn't confirm may have happened.
 */
export const reviewSubmittedSchema = z.object({ caveat: z.string().nullable() });
export type ReviewSubmitted = z.infer<typeof reviewSubmittedSchema>;

/** A review the forge took whole. */
export const REVIEW_TAKEN: ReviewSubmitted = { caveat: null };
