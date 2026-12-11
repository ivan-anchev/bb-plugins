// A merge request's discussions and the reader's draft notes as GitLab's REST API serves them, read
// once here: every sha through the shared sha schema, every note's kind and every position's shape
// checked, so anything else GitLab sends is an unreadable answer rather than a guess. Pure.
import { z } from "zod";
import type { LineRef } from "../../comments/comment-schema.ts";
import { commitShaSchema } from "../commit-sha.ts";

const lineNumber = z.number().int().positive();

/**
 * A line a position names: `new_line` on an added or a context line, only `old_line` on a removed
 * one. A line range's ends leave out the side they aren't on; a position's own lines send it null.
 */
function lineRefOf(line: { old_line?: number | null; new_line?: number | null }, context: z.RefinementCtx): LineRef {
  if (line.new_line != null) return { side: "new", line: line.new_line };
  if (line.old_line != null) return { side: "old", line: line.old_line };
  context.addIssue({ code: "custom", message: "a line on neither side" });
  return z.NEVER;
}

const rangeEndSchema = z.object({ old_line: lineNumber.nullish(), new_line: lineNumber.nullish() }).transform(lineRefOf);

// The three commits GitLab diffed by when the note was written, or where it moved the note since.
const shas = { base_sha: commitShaSchema, start_sha: commitShaSchema, head_sha: commitShaSchema };

// GitLab names a file by its new path, and a deleted file's by its old one.
const paths = { old_path: z.string(), new_path: z.string().nullable() };

/**
 * Where a diff note is: on lines (`text`), its last one `end`, a range's first in `line_range`; or
 * on a whole file (`file`, or a spot on an image).
 */
export const positionSchema = z.discriminatedUnion("position_type", [
  z
    .object({ ...shas, ...paths, position_type: z.literal("text"), old_line: lineNumber.nullable(), new_line: lineNumber.nullable(), line_range: z.object({ start: rangeEndSchema }).nullable() })
    .transform(({ old_line, new_line, ...position }, context) => ({ ...position, end: lineRefOf({ old_line, new_line }, context) })),
  z.object({ ...shas, ...paths, position_type: z.enum(["file", "image"]) }),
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
