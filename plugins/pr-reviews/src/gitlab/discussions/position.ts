// Where a GitLab diff note sits, in the canonical thread's terms: its lines at one commit, and
// whether it is outdated, each by GitLab's own rule. Pure.
import type { ReviewThread } from "../../comments/thread-schema.ts";
import type { DiffRefs } from "../pinned-diff.ts";
import type { Position } from "./notes.ts";

/**
 * GitLab's rule (DiffPositionableNote#active?): a note is current while its position's three
 * commits are the merge request's. GitLab moves a note to the new commits after a push when its
 * line is still there, so a note left on older ones is outdated.
 */
export const isOutdated = (position: Position, refs: DiffRefs): boolean =>
  position.base_sha !== refs.baseSha || position.start_sha !== refs.startSha || position.head_sha !== refs.headSha;

/**
 * The note's subject: a whole file, or lines at the position's head. GitLab serves no hunk with a
 * note, so there is no excerpt.
 */
export function subjectOf(position: Position): ReviewThread["subject"] {
  if (position.position_type !== "text") return { kind: "file" };
  const { start, end } = position;
  return { kind: "lines", anchors: [{ commit: position.head_sha, start, end }], excerpt: [] };
}
