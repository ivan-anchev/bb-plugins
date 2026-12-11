// Where a GitLab diff note sits, in the canonical thread's terms: its file, its lines at one
// commit, and whether it is outdated, each by GitLab's own rule. Pure.
import type { ReviewThread } from "../../comments/thread-schema.ts";
import type { Position } from "./notes.ts";

/** The three commits GitLab diffs a merge request by, as it holds them now. */
export type DiffRefs = { baseSha: string; startSha: string; headSha: string };

/** The file a note is on: GitLab's own `file_path`, the new path, or the old one when it has none. */
export const pathOf = (position: Position): string => position.new_path || position.old_path;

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
  const { end, line_range } = position;
  const start = line_range === null || (line_range.start.side === end.side && line_range.start.line === end.line) ? null : line_range.start;
  return { kind: "lines", anchors: [{ commit: position.head_sha, start, end }], excerpt: [] };
}
