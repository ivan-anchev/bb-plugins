// Where a new note goes on a merge request's diff, in GitLab's terms, built from the server's own
// parse of the diff pinned to `refs`: the app names only a file and lines, and a line the parse
// doesn't hold is refused, never placed elsewhere. Pure.
import { createHash } from "node:crypto";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { CommentRequest, LineRef } from "../../comments/comment-schema.ts";
import { numberedLines, type DiffFile, type NumberedLine } from "../../diff/diff-schema.ts";
import type { DiffRefs } from "../pinned-diff.ts";

/** A line of the diff: its numbers on each side it is on, where it is (its hunk, and its place in it), and GitLab's line code for it. */
type DiffLine = { numbers: NumberedLine; hunk: number; index: number; lineCode: string };

/** One side's line numbers as GitLab takes them: an added line only `new_line`, a removed one only `old_line`, a context line both. */
type LineNumbers = { old_line?: number; new_line?: number };

/** A range's end: its numbers, its line code, and its `type`, "new" for an added line and "old" otherwise. */
type RangeEnd = LineNumbers & { line_code: string; type: "new" | "old" };

/** A note's position, field for field as GitLab's API takes it. */
export type NotePosition = { base_sha: string; start_sha: string; head_sha: string; old_path: string; new_path: string } & (
  | ({ position_type: "text"; line_range?: { start: RangeEnd; end: RangeEnd } } & LineNumbers)
  | { position_type: "file" }
);

export function positionOf(request: CommentRequest, files: readonly DiffFile[], refs: DiffRefs): NotePosition {
  const file = files.find((candidate) => candidate.path === request.path);
  if (file === undefined) throw refusal(`The merge request's diff no longer changes ${request.path}. Refresh, then comment.`);
  const where = { base_sha: refs.baseSha, start_sha: refs.startSha, head_sha: refs.headSha, old_path: file.previousPath ?? file.path, new_path: file.path };
  switch (request.kind) {
    case "file":
      return { ...where, position_type: "file" };
    case "line": {
      const lines = diffLinesOf(file);
      const end = lineAt(lines, request.end);
      if (request.start === null) return { ...where, position_type: "text", ...numbersOf(end) };
      const start = lineAt(lines, request.start);
      // As the comment box does, a range is a stretch of one hunk, first line first.
      if (start.hunk !== end.hunk || start.index > end.index) throw refusal("These lines aren't one stretch of a single hunk, so GitLab can't anchor a comment to them. Select them again.");
      return { ...where, position_type: "text", ...numbersOf(end), line_range: { start: rangeEndOf(start), end: rangeEndOf(end) } };
    }
    default:
      return request satisfies never;
  }
}

function lineAt(lines: readonly DiffLine[], { side, line }: LineRef): DiffLine {
  const found = lines.find((candidate) => candidate.numbers[side] === line);
  if (found === undefined) throw refusal(`The merge request's diff has no line ${line} on its ${side} side. Refresh, then select the lines again.`);
  return found;
}

const numbersOf = ({ numbers }: DiffLine): LineNumbers => ({
  ...(numbers.old === null ? {} : { old_line: numbers.old }),
  ...(numbers.new === null ? {} : { new_line: numbers.new }),
});

const rangeEndOf = (line: DiffLine): RangeEnd => ({ line_code: line.lineCode, type: line.numbers.old === null ? "new" : "old", ...numbersOf(line) });

/**
 * Every line of the file's hunks, numbered as the diff numbers them, with GitLab's line code: the
 * sha1 of the file's path, then the old and new counters of GitLab's diff parser. Those start at the
 * hunk header's numbers as git wrote them and count on through the hunk, so an added line carries
 * the old side's next number and a removed one the new side's.
 */
function diffLinesOf(file: DiffFile): DiffLine[] {
  const pathHash = createHash("sha1").update(file.path).digest("hex");
  return file.hunks.flatMap((hunk, hunkIndex) => {
    let old = hunk.oldStart;
    let next = hunk.newStart;
    // `\ No newline at end of file` is on neither side, so it is no line.
    return numberedLines(hunk).flatMap((numbers, index): DiffLine[] => {
      if (numbers.old === null && numbers.new === null) return [];
      const lineCode = `${pathHash}_${old}_${next}`;
      if (numbers.old !== null) old++;
      if (numbers.new !== null) next++;
      return [{ numbers, hunk: hunkIndex, index, lineCode }];
    });
  });
}

const refusal = (message: string) => new Refusal({ code: "invalid", message });
