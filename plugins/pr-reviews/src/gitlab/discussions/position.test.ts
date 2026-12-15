import assert from "node:assert/strict";
import { test } from "node:test";
import { draftNoteSchema, positionSchema } from "./notes.ts";
import { isOutdated, subjectOf } from "./position.ts";

const [BASE, START, HEAD, OTHER] = ["a", "b", "c", "d"].map((digit) => digit.repeat(40));
const REFS = { baseSha: BASE, startSha: START, headSha: HEAD };

const positionAt = ({ base = BASE, start = START, head = HEAD } = {}) =>
  positionSchema.parse({ base_sha: base, start_sha: start, head_sha: head, old_path: "cart.js", new_path: "cart.js", position_type: "text", old_line: 2, new_line: 2, line_range: null });

test("a note is outdated unless its position's three commits are all the merge request's", () => {
  const table = [
    { position: positionAt(), outdated: false },
    { position: positionAt({ base: OTHER }), outdated: true },
    { position: positionAt({ start: OTHER }), outdated: true },
    { position: positionAt({ head: OTHER }), outdated: true },
    { position: positionAt({ base: OTHER, start: OTHER, head: OTHER }), outdated: true },
  ];
  for (const { position, outdated } of table) assert.equal(isOutdated(position, REFS), outdated, JSON.stringify(position));
});

test("a note's file is its new path, or its old one when GitLab sends none; a position on neither is not read", () => {
  const file = (old_path: string | null, new_path: string | null) =>
    positionSchema.safeParse({ base_sha: BASE, start_sha: START, head_sha: HEAD, old_path, new_path, position_type: "file" });
  const text = (old_path: string | null, new_path: string | null) =>
    positionSchema.safeParse({ base_sha: BASE, start_sha: START, head_sha: HEAD, old_path, new_path, position_type: "text", old_line: null, new_line: 7, line_range: null });
  assert.equal(file("gone.js", "cart.js").data?.path, "cart.js");
  assert.equal(file("gone.js", null).data?.path, "gone.js");
  assert.equal(file("gone.js", "").data?.path, "gone.js");
  assert.equal(text(null, "cart.js").data?.path, "cart.js");
  assert.equal(text(null, null).success, false);
  assert.equal(file("", "").success, false);
});

test("a note on lines is on the range's first line through its own; a range that starts on no line, or on the note's own, is the note's line alone", () => {
  const textAt = (line_range: unknown) =>
    subjectOf(positionSchema.parse({ base_sha: BASE, start_sha: START, head_sha: HEAD, old_path: "cart.js", new_path: "cart.js", position_type: "text", old_line: null, new_line: 9, line_range }));
  const lines = (start: unknown) => ({ kind: "lines", anchors: [{ commit: HEAD, start, end: { side: "new", line: 9 } }], excerpt: [] });
  const end = { line_code: "x_8_9", type: "new", old_line: null, new_line: 9 };

  assert.deepEqual(textAt({ start: { line_code: "x_2_2", type: null, old_line: 2, new_line: 2 }, end }), lines({ side: "new", line: 2 }));
  assert.deepEqual(textAt({ start: { line_code: "x_3_2", type: "old", old_line: 3, new_line: null }, end }), lines({ side: "old", line: 3 }));
  assert.deepEqual(textAt({ start: { line_code: "x_1_1", type: "match", old_line: null, new_line: null }, end }), lines(null));
  assert.deepEqual(textAt({ start: { line_code: "x_1_1" }, end }), lines(null));
  assert.deepEqual(textAt({ end }), lines(null));
  assert.deepEqual(textAt({ start: end, end }), lines(null));
  assert.deepEqual(textAt(null), lines(null));
});

test("a position on no line, or with a commit that isn't a full sha, is not read", () => {
  const text = { base_sha: BASE, start_sha: START, head_sha: HEAD, old_path: "cart.js", new_path: "cart.js", position_type: "text", line_range: null };
  assert.equal(positionSchema.safeParse({ ...text, old_line: null, new_line: null }).success, false);
  assert.equal(positionSchema.safeParse({ ...text, head_sha: "main", old_line: 1, new_line: 1 }).success, false);
});

test("a draft's position is a place on the diff only when GitLab would publish it there, complete; an incomplete one is none", () => {
  const draftAt = (position: Record<string, unknown>) => draftNoteSchema.safeParse({ id: 1, discussion_id: null, note: "Draft.", position });
  const shas = { base_sha: BASE, start_sha: START, head_sha: HEAD };
  const text = { ...shas, old_path: "cart.js", new_path: "cart.js", position_type: "text", old_line: null, new_line: null, line_range: null };
  const image = { ...shas, old_path: "logo.png", new_path: "logo.png", position_type: "image", x: 1, y: 2, width: 10, height: 10 };
  const nowhere = { base_sha: null, start_sha: null, head_sha: null, old_path: null, new_path: null, position_type: "text", old_line: null, new_line: null, line_range: null };

  assert.equal(draftAt({ ...text, new_line: 7 }).data?.position?.path, "cart.js");
  assert.equal(draftAt(image).data?.position?.position_type, "image");
  assert.equal(draftAt(nowhere).data?.position, null);
  assert.equal(draftAt(text).data?.position, null, "no line");
  assert.equal(draftAt({ ...text, new_line: 7, head_sha: null }).data?.position, null, "no head commit");
  assert.equal(draftAt({ ...text, new_line: 7, old_path: null, new_path: null }).data?.position, null, "no file");
  assert.equal(draftAt({ ...image, x: null }).data?.position, null, "no spot");
  assert.equal(draftAt({ ...text, new_line: 7, head_sha: "main" }).success, false, "complete, with a commit that isn't a full sha");
});
