import assert from "node:assert/strict";
import { test } from "node:test";
import { positionSchema } from "./notes.ts";
import { isOutdated, pathOf } from "./position.ts";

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

test("a note's file is its new path, or its old one when GitLab sends none", () => {
  const file = (new_path: string | null) => positionSchema.parse({ base_sha: BASE, start_sha: START, head_sha: HEAD, old_path: "gone.js", new_path, position_type: "file" });
  assert.equal(pathOf(file("cart.js")), "cart.js");
  assert.equal(pathOf(file(null)), "gone.js");
  assert.equal(pathOf(file("")), "gone.js");
});

test("a position on no line, or with a commit that isn't a full sha, is not read", () => {
  const text = { base_sha: BASE, start_sha: START, head_sha: HEAD, old_path: "cart.js", new_path: "cart.js", position_type: "text", line_range: null };
  assert.equal(positionSchema.safeParse({ ...text, old_line: null, new_line: null }).success, false);
  assert.equal(positionSchema.safeParse({ ...text, head_sha: "main", old_line: 1, new_line: 1 }).success, false);
});
