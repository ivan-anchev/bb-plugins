// A merge request's discussions and the reader's draft notes as GitLab's REST API serves them, read
// once here: every sha through the shared sha schema, every note's kind and every position's shape
// checked, so anything else GitLab sends is an unreadable answer rather than a guess. Pure.
import { z } from "zod";
import type { LineRef } from "../../comments/comment-schema.ts";
import { commitShaSchema } from "../commit-sha.ts";

const lineNumber = z.number().int().positive();
const lineNumbers = { old_line: lineNumber.nullish(), new_line: lineNumber.nullish() };
type LineNumbers = { old_line?: number | null; new_line?: number | null };

/**
 * The line a diff line's numbers name: `new_line` on an added or a context line, only `old_line` on
 * a removed one. A line that isn't code, a hunk header (`match`) or a "\ No newline" marker, has
 * neither (Gitlab::Diff::Line#old_line and #new_line are nil when it is `meta?`).
 */
function lineOf({ old_line, new_line }: LineNumbers): LineRef | null {
  if (new_line != null) return { side: "new", line: new_line };
  if (old_line != null) return { side: "old", line: old_line };
  return null;
}

/**
 * The first line of a note on several lines, or null on a note on one line. GitLab stores
 * `line_range` as it was sent, its ends and their fields all optional (API::Discussions,
 * API::DraftNotes), and its web UI copies the numbers of the diff line a range starts on
 * (formatLineRange in notes/components/multiline_comment_utils.js), so a range can start on a hunk
 * header, on no line. GitLab places a note by its own `old_line`/`new_line`, never by its range,
 * and reads a range start on no line as no first line (Gitlab::Diff::Position#line_range_start_position),
 * so such a note is on its own line alone. The range's `end` is the note's own line, so it isn't read.
 */
function firstLineOf(lineRange: { start?: LineNumbers } | null, end: LineRef): LineRef | null {
  const start = lineRange?.start ? lineOf(lineRange.start) : null;
  return start === null || (start.side === end.side && start.line === end.line) ? null : start;
}

// The three commits GitLab diffed by when the note was written, or where it moved the note since.
const shas = { base_sha: commitShaSchema, start_sha: commitShaSchema, head_sha: commitShaSchema };

// GitLab sends the paths it was given, either of them null; it names the file by the new one, or
// the old one without it (Gitlab::Diff::Position#file_path), and requires one (#complete?).
const paths = { old_path: z.string().nullable(), new_path: z.string().nullable() };

function fileOf({ old_path, new_path }: { old_path: string | null; new_path: string | null }, context: z.RefinementCtx): string {
  const path = new_path || old_path;
  if (path) return path;
  context.addIssue({ code: "custom", message: "a position on no file" });
  return z.NEVER;
}

/**
 * Where a diff note is, on its file's `path`: on lines (`text`), its last one `end` and its first
 * `start` when it has several; or on the whole file (`file`, or a spot on an image). GitLab checks
 * every position it stores against one JSON schema (DiffPositionableNote, json_schemas/position.json),
 * so these are all the shapes it serves, and anything else is an unreadable answer.
 */
export const positionSchema = z.discriminatedUnion("position_type", [
  z
    .object({ ...shas, ...paths, position_type: z.literal("text"), old_line: lineNumber.nullable(), new_line: lineNumber.nullable(), line_range: z.object({ start: z.object(lineNumbers).optional() }).nullable() })
    .transform(({ old_path, new_path, old_line, new_line, line_range, ...position }, context) => {
      // A note on text is on a line (Gitlab::Diff::Formatters::TextFormatter#complete?).
      const end = lineOf({ old_line, new_line });
      if (end === null) {
        context.addIssue({ code: "custom", message: "a line on neither side" });
        return z.NEVER;
      }
      return { ...position, path: fileOf({ old_path, new_path }, context), start: firstLineOf(line_range, end), end };
    }),
  z
    .object({ ...shas, ...paths, position_type: z.enum(["file", "image"]) })
    .transform(({ old_path, new_path, ...position }, context) => ({ ...position, path: fileOf({ old_path, new_path }, context) })),
]);
export type Position = z.infer<typeof positionSchema>;

const authorSchema = z.object({ username: z.string() });

// GitLab sends whether a note is resolved, and by whom, only for a note that can be.
const noteFields = {
  id: z.number().int(),
  body: z.string(),
  author: authorSchema,
  created_at: z.string(),
  system: z.boolean(),
  resolvable: z.boolean(),
  resolved: z.boolean().default(false),
  resolved_by: authorSchema.nullable().default(null),
};

/** A note: on the diff (`DiffNote`), or on the conversation, in a thread or on its own. */
const noteSchema = z.discriminatedUnion("type", [
  z.object({ ...noteFields, type: z.literal("DiffNote"), position: positionSchema }),
  z.object({ ...noteFields, type: z.literal(["DiscussionNote", null]) }),
]);
export type Note = z.infer<typeof noteSchema>;

/** A discussion: a thread of notes, or one note on its own (`individual_note`), oldest first. */
export const discussionSchema = z.object({ id: z.string(), individual_note: z.boolean(), notes: z.array(noteSchema).min(1) });
export type Discussion = z.infer<typeof discussionSchema>;

// GitLab sends an unpositioned draft a position whose every field is null.
const noPositionSchema = z.object({ head_sha: z.null() }).transform(() => null);

/**
 * One of the reader's draft notes, which GitLab publishes when they submit their review: a reply
 * in `discussion_id`, a new thread at `position`, or a comment on the conversation. GitLab keeps no
 * time for a draft.
 */
export const draftNoteSchema = z.object({ id: z.number().int(), discussion_id: z.string().nullable(), note: z.string(), position: z.union([positionSchema, noPositionSchema]) });
export type DraftNote = z.infer<typeof draftNoteSchema>;
