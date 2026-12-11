// The ways the reader can submit their review, pending or new, in the review popover. Pure.
import type { ReviewEvent } from "../../comments/review-schema.ts";

export type ReviewEventOption = { event: ReviewEvent; label: string; description: string };

const OPTIONS = {
  COMMENT: { event: "COMMENT", label: "Comment", description: "General feedback, without approving." },
  APPROVE: { event: "APPROVE", label: "Approve", description: "Approve merging these changes." },
  REQUEST_CHANGES: { event: "REQUEST_CHANGES", label: "Request changes", description: "Feedback that must be addressed before merging." },
} as const satisfies { [Event in ReviewEvent]: ReviewEventOption & { event: Event } };

/** The options for `events`, the ways the reader's forge lets them submit (the comments read's viewer). */
export const reviewEventOptions = (events: readonly ReviewEvent[]): readonly ReviewEventOption[] => events.map((event) => OPTIONS[event]);

/**
 * GitHub refuses a new review, with no pending comments, as a comment with no body, and says
 * nothing of why; an approval or a request for changes needs none, nor does a pending review.
 */
export function bodyRequired(event: ReviewEvent, pending: boolean): boolean {
  return !pending && event === "COMMENT";
}
