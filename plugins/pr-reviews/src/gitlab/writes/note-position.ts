// Where a new note goes on a merge request's diff, in GitLab's terms, built from the server's own
// parse of the diff pinned to `refs`: the app names only a file and lines, and a line the parse
// doesn't hold is refused, never placed elsewhere. Pure.
import { createHash } from "node:crypto";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { CommentRequest, LineRef } from "../../comments/comment-schema.ts";
import type { DiffFile, Hunk } from "../../diff/diff-schema.ts";
import type { DiffRefs } from "../pinned-diff.ts";

/** A diff line as GitLab names it: its number on each side it is on, and its line code. */
type DiffLine = { kind: "added" | "removed" | "context"; old: number | null; new: number | null; lineCode: string };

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
      return { ...where, position_type: "text", ...numbersOf(end), line_range: { start: rangeEndOf(lineAt(lines, request.start)), end: rangeEndOf(end) } };
    }
    default:
      return request satisfies never;
  }
}

function lineAt(lines: readonly DiffLine[], { side, line }: LineRef): DiffLine {
  const found = lines.find((candidate) => candidate[side] === line);
  if (found === undefined) throw refusal(`The merge request's diff has no line ${line} on its ${side} side. Refresh, then select the lines again.`);
  return found;
}

function numbersOf({ kind, old, new: next }: DiffLine): LineNumbers {
  switch (kind) {
    case "added":
      return { new_line: next! };
    case "removed":
      return { old_line: old! };
    case "context":
      return { old_line: old!, new_line: next! };
    default:
      return kind satisfies never;
  }
}

const rangeEndOf = (line: DiffLine): RangeEnd => ({ line_code: line.lineCode, type: line.kind === "added" ? "new" : "old", ...numbersOf(line) });

/**
 * Every line of the file's hunks, numbered as GitLab's diff parser numbers them: each side's count
 * starts at its hunk header's number as git wrote it, so an added line carries the old side's next
 * number and a removed one the new side's. A line code is the sha1 of the file's path, then those
 * two numbers.
 */
function diffLinesOf(file: DiffFile): DiffLine[] {
  const pathHash = createHash("sha1").update(file.path).digest("hex");
  return file.hunks.flatMap((hunk) => hunkLinesOf(hunk, pathHash));
}

function hunkLinesOf(hunk: Hunk, pathHash: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let old = hunk.oldStart;
  let next = hunk.newStart;
  for (const text of hunk.lines) {
    const lineCode = `${pathHash}_${old}_${next}`;
    switch (text[0]) {
      case " ":
        lines.push({ kind: "context", old: old++, new: next++, lineCode });
        break;
      case "-":
        lines.push({ kind: "removed", old: old++, new: null, lineCode });
        break;
      case "+":
        lines.push({ kind: "added", old: null, new: next++, lineCode });
        break;
      // `\ No newline at end of file` is on neither side.
    }
  }
  return lines;
}

const refusal = (message: string) => new Refusal({ code: "invalid", message });
