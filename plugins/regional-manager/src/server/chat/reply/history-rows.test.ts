import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionIdSchema } from "../../../model/decision.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { noteIdSchema, type News } from "../../../model/chat/note.ts";
import { pointerOf } from "../../../model/chat/news/pointer.ts";
import type { Subject } from "../../../model/chat/news/subject.ts";
import { coordinatorIdSchema } from "../../../model/role.ts";
import { historyRows, type HistoryRow } from "./history-rows.ts";

// A message 0.61 to 0.65 posted with rows draws them as it did then: one row per subject, case set
// aside, rows with a now update first, then newest first; in a row, the latest update, and the ones
// it replaced, newest first. A note about nothing is a row of its own. A pointer to a question leads
// its issue's row, first, in the order asked, the issue's other notes under it, newest first.

const issue = (id: string): Subject => ({ kind: "issue", issueId: issueIdSchema.parse(id) });
const words = (text: string): Subject => ({ kind: "words", words: text });

const note = (n: number, urgency: News["urgency"], minute: number, about: Subject | null = null): Extract<News, { asks: null }> => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at: minute * 60_000,
  about,
  asks: null,
});

const a = note(1, "news", 10, issue("BBP-12"));
const b = note(2, "news", 20, issue("BBP-14"));
const c = note(3, "now", 15, issue("BBP-9"));
const d = note(4, "now", 25);
const e = note(5, "news", 30, issue("BBP-12"));
const f = note(6, "news", 12, words("The release"));
const g = note(7, "news", 22, words("the RELEASE"));
const h = note(8, "news", 5);
const later = note(9, "news", 40, issue("BBP-9"));

const ROWS: { label: string; notes: [News, ...News[]]; rows: HistoryRow[] }[] = [
  { label: "one note is one row", notes: [a], rows: [{ latest: a, earlier: [] }] },
  { label: "two subjects: rows newest first", notes: [a, b], rows: [{ latest: b, earlier: [] }, { latest: a, earlier: [] }] },
  { label: "the order they come in doesn't count", notes: [b, a], rows: [{ latest: b, earlier: [] }, { latest: a, earlier: [] }] },
  { label: "a now row comes first", notes: [a, c, b], rows: [{ latest: c, earlier: [] }, { latest: b, earlier: [] }, { latest: a, earlier: [] }] },
  { label: "a later update on a subject replaces the earlier in its row", notes: [a, b, e], rows: [{ latest: e, earlier: [a] }, { latest: b, earlier: [] }] },
  { label: "words fold with case set aside", notes: [f, g, b], rows: [{ latest: g, earlier: [f] }, { latest: b, earlier: [] }] },
  { label: "notes about nothing are rows of their own, never replaced", notes: [h, d, a], rows: [{ latest: d, earlier: [] }, { latest: a, earlier: [] }, { latest: h, earlier: [] }] },
  { label: "a row with a now update first, even when a later update replaced it", notes: [c, later, b], rows: [{ latest: later, earlier: [c] }, { latest: b, earlier: [] }] },
];

for (const row of ROWS) {
  test(`rows: ${row.label}`, () => assert.deepEqual(historyRows(row.notes), row.rows));
}

test("of two updates on one subject written at the same moment, the one kept later is the latest; the other goes under Earlier", () => {
  const [kept1, kept2] = [note(14, "news", 50, issue("BBP-12")), note(15, "news", 50, issue("BBP-12"))];
  assert.deepEqual(historyRows([kept1, kept2]), [{ latest: kept2, earlier: [kept1] }]);
  assert.deepEqual(historyRows([kept2, kept1]), [{ latest: kept1, earlier: [kept2] }], "the order given is the order kept");
});

const asked = (n: number, minute: number, issueId: string, question: string) =>
  pointerOf("regional-manager", a.coordinatorId, { id: decisionIdSchema.parse(`d${n}`), issueId: issueIdSchema.parse(issueId), question, askedAt: minute * 60_000 }, noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`));

test("a pointer's row comes first, and holds the news on its issue under Earlier, newest first, an update written after it included", () => {
  const pointer = asked(1, 40, "BBP-12", "Cap images at 640px?");
  const after = note(10, "news", 50, issue("BBP-12"));
  assert.deepEqual(historyRows([a, b, pointer, after]), [{ latest: pointer, earlier: [after, a] }, { latest: b, earlier: [] }]);
});

test("a pointer whose issue has no news is a row of its own, first; rows on other subjects, and a note about nothing, stay as they were", () => {
  const pointer = asked(1, 40, "BBP-20", "Cap images at 640px?");
  assert.deepEqual(historyRows([h, a, b, pointer]), [{ latest: pointer, earlier: [] }, { latest: b, earlier: [] }, { latest: a, earlier: [] }, { latest: h, earlier: [] }]);
});

test("two pointers on different issues lead their rows first, in the order asked", () => {
  const [first, second] = [asked(1, 40, "BBP-12", "Cap images?"), asked(2, 45, "BBP-14", "Drop Node 20?")];
  assert.deepEqual(historyRows([d, second, first]).map(({ latest }) => latest), [first, second, d]);
});

test("two pointers on one issue share its row, led by the newer; the older stays in it under Earlier, beside the issue's news", () => {
  const [first, second] = [asked(1, 40, "BBP-12", "Cap images?"), asked(2, 45, "BBP-12", "Drop Node 20?")];
  assert.deepEqual(historyRows([a, first, second, e]), [{ latest: second, earlier: [first, e, a] }]);
});
