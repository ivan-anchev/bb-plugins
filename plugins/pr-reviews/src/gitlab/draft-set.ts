// The reader's pending review on GitLab, which GitLab keeps as their draft notes on the merge request
// rather than as a review with an id. Its handle names the drafts the page read, `drafts:<id>,<id>`,
// so each set of drafts is its own review: one submitted or discarded is never mistaken for the next,
// and a write acts only on the drafts the reader saw. Pure.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";

const PREFIX = "drafts:";

/** The handle of the reader's pending review of `ids`, or null when they have no drafts. */
export const draftSetHandle = (ids: readonly number[]): string | null => (ids.length === 0 ? null : `${PREFIX}${[...ids].sort((one, other) => one - other).join(",")}`);

const handleSchema = z.string().regex(/^drafts:\d+(?:,\d+)*$/);

/** The drafts a pending review's handle names, none for a new review (null). Refuses a handle this adapter didn't make. */
export function draftIdsOf(reviewId: string | null): number[] {
  if (reviewId === null) return [];
  if (!handleSchema.safeParse(reviewId).success) throw new Refusal({ code: "invalid", message: "That isn't a GitLab review this page read. Refresh, then try again." });
  return reviewId.slice(PREFIX.length).split(",").map(Number);
}
