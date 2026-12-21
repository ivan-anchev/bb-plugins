import assert from "node:assert/strict";
import { test } from "node:test";
import { idsOfDirective, MAX_SUMMARY, noteIdSchema, visibleText, type News } from "../note.ts";
import { decisionIdSchema } from "../../decision.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { composed, rows, span, unreadList } from "./batch.ts";
import { pointerOf } from "./pointer.ts";
import type { Subject } from "./subject.ts";

// A batch reads as one message, led by its first update's summary, the oldest, which bb can't edit
// as rows join it later; one note by its own. Under it one directive line names every note, oldest
// first. Rows fold the notes by subject, case set aside: rows with a now update first, then newest
// first; in a row, the latest update, and the ones it replaced, newest first. A note about nothing
// is a row of its own. It is kept under, and keyed by, its oldest note, so a retry names the same item.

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

/** A row as rows gives it. */
type Row = ReturnType<typeof rows>[number];
const ROWS: { label: string; notes: [News, ...News[]]; rows: Row[]; oldestFirst: News[] }[] = [
  { label: "one note leads with its own summary", notes: [a], rows: [{ latest: a, earlier: [] }], oldestFirst: [a] },
  { label: "two subjects: rows newest first, led by the oldest", notes: [a, b], rows: [{ latest: b, earlier: [] }, { latest: a, earlier: [] }], oldestFirst: [a, b] },
  { label: "the order they come in doesn't count", notes: [b, a], rows: [{ latest: b, earlier: [] }, { latest: a, earlier: [] }], oldestFirst: [a, b] },
  { label: "a now row comes first, and the oldest still leads", notes: [a, c, b], rows: [{ latest: c, earlier: [] }, { latest: b, earlier: [] }, { latest: a, earlier: [] }], oldestFirst: [a, c, b] },
  { label: "a later update on a subject replaces the earlier in its row, which still leads", notes: [a, b, e], rows: [{ latest: e, earlier: [a] }, { latest: b, earlier: [] }], oldestFirst: [a, b, e] },
  { label: "words fold with case set aside", notes: [f, g, b], rows: [{ latest: g, earlier: [f] }, { latest: b, earlier: [] }], oldestFirst: [f, b, g] },
  { label: "notes about nothing are rows of their own, never replaced", notes: [h, d, a], rows: [{ latest: d, earlier: [] }, { latest: a, earlier: [] }, { latest: h, earlier: [] }], oldestFirst: [h, a, d] },
  { label: "an older now row is first, and leads", notes: [d, e], rows: [{ latest: d, earlier: [] }, { latest: e, earlier: [] }], oldestFirst: [d, e] },
  { label: "a row with a now update first, even when a later update replaced it", notes: [c, note(9, "news", 40, issue("BBP-9")), b], rows: [{ latest: note(9, "news", 40, issue("BBP-9")), earlier: [c] }, { latest: b, earlier: [] }], oldestFirst: [c, b, note(9, "news", 40, issue("BBP-9"))] },
];

for (const row of ROWS) {
  test(`rows and lead: ${row.label}`, () => {
    assert.deepEqual(rows(row.notes), row.rows);
    const { id, key, markdown } = composed(row.notes);
    const [lead, directive, ...more] = markdown.split("\n\n");
    const [oldest] = row.oldestFirst;
    assert.equal(lead, oldest?.summary, "led by the first update, the oldest");
    assert.deepEqual(idsOfDirective(/^::rm-notes\{ids="([^"]+)"\}$/.exec(directive ?? "")?.[1]), row.oldestFirst.map(({ id }) => id), "the lead's id first, the rest oldest first");
    assert.deepEqual(more, []);
    assert.deepEqual([id, key], [oldest?.id, `news-${oldest?.id}`], "kept under, and keyed by, the oldest note");
  });
}

test("of two updates written at the same moment, the one kept first leads the message", () => {
  const [kept1, kept2] = [note(16, "news", 50, issue("BBP-12")), note(17, "news", 50, issue("BBP-14"))];
  assert.equal(composed([kept1, kept2]).markdown.split("\n\n")[0], "Update 16.");
  assert.equal(composed([kept2, kept1]).markdown.split("\n\n")[0], "Update 17.");
});

test("of two updates on one subject written at the same moment, the one kept later is the latest; the other goes under Earlier", () => {
  const [kept1, kept2] = [note(14, "news", 50, issue("BBP-12")), note(15, "news", 50, issue("BBP-12"))];
  assert.deepEqual(rows([kept1, kept2]), [{ latest: kept2, earlier: [kept1] }]);
  assert.deepEqual(rows([kept2, kept1]), [{ latest: kept1, earlier: [kept2] }], "the order given is the order kept");
});

test("a batch's facts count its notes and span the oldest to the newest", () => {
  assert.deepEqual(span([b, a, c]), { count: 3, from: a.at, to: b.at });
  assert.deepEqual(span([c]), { count: 1, from: c.at, to: c.at });
});

const UNREAD: { label: string; sent: News[]; waiting: News[]; list: string[] }[] = [
  { label: "nothing unread lists nothing", sent: [], waiting: [], list: [] },
  {
    label: "sent rows first, then waiting ones, each oldest first, a subject's updates on one line",
    sent: [b, a],
    waiting: [g, f, note(11, "now", 45, issue("BBP-9"))],
    list: [
      "- BBP-12, 1970-01-01T00:10Z, sent: Update 1.",
      "- BBP-14, 1970-01-01T00:20Z, sent: Update 2.",
      "- the RELEASE, 1970-01-01T00:22Z, waiting: Update 7.",
      "  - earlier, 1970-01-01T00:12Z: Update 6.",
      "- BBP-9, 1970-01-01T00:45Z, waiting, now: Update 11.",
    ],
  },
  { label: "a note about nothing names no subject, and shows its words, not its Markdown", sent: [{ ...h, summary: "**[BBP-3](/x)** merged." }], waiting: [], list: ["- 1970-01-01T00:05Z, sent: BBP-3 merged."] },
];

for (const { label, sent, waiting, list } of UNREAD) {
  test(`unreadList: ${label}`, () => assert.deepEqual(unreadList({ sent, waiting }), list));
}

// A pointer to a question (pointer.ts) is a message of its own, led by its line. Among rows, as of
// an answer's carried news, it leads its issue's row, first, in the order asked: the issue's other
// notes sit under it as Earlier, newest first, so the issue shows once.
const asked = (n: number, minute: number, issueId: string, question: string) =>
  pointerOf("regional-manager", a.coordinatorId, { id: decisionIdSchema.parse(`d${n}`), issueId: issueIdSchema.parse(issueId), question, askedAt: minute * 60_000 }, noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`));

test("a pointer's message is led by its own line; its row comes first, and holds the news on its issue under Earlier, newest first, an update written after it included", () => {
  const pointer = asked(1, 40, "BBP-12", "Cap images at 640px?");
  const after = note(10, "news", 50, issue("BBP-12"));
  assert.equal(composed([pointer, after]).markdown.split("\n\n")[0], pointer.summary);
  assert.deepEqual(rows([a, b, pointer, after]), [{ latest: pointer, earlier: [after, a] }, { latest: b, earlier: [] }]);
});

test("a pointer whose issue has no news is a row of its own, first; rows on other subjects, and a note about nothing, stay as they were", () => {
  const pointer = asked(1, 40, "BBP-20", "Cap images at 640px?");
  assert.deepEqual(rows([h, a, b, pointer]), [{ latest: pointer, earlier: [] }, { latest: b, earlier: [] }, { latest: a, earlier: [] }, { latest: h, earlier: [] }]);
});

test("two pointers on different issues lead their rows first, in the order asked", () => {
  const [first, second] = [asked(1, 40, "BBP-12", "Cap images?"), asked(2, 45, "BBP-14", "Drop Node 20?")];
  assert.deepEqual(rows([d, second, first]).map(({ latest }) => latest), [first, second, d]);
});

test("two pointers on one issue share its row, led by the newer; the older stays in it under Earlier, beside the issue's news", () => {
  const [first, second] = [asked(1, 40, "BBP-12", "Cap images?"), asked(2, 45, "BBP-12", "Drop Node 20?")];
  assert.deepEqual(rows([a, first, second, e]), [{ latest: second, earlier: [first, e, a] }]);
});

test("unreadList: a question and an update on one issue are one line, the question's, with the update under it", () => {
  const pointer = asked(1, 40, "BBP-12", "Cap images at 640px?");
  assert.deepEqual(unreadList({ sent: [pointer, note(10, "news", 50, issue("BBP-12"))], waiting: [] }), [
    "- BBP-12, 1970-01-01T00:40Z, sent, now: I have a question for you on BBP-12: Cap images at 640px?",
    "  - earlier, 1970-01-01T00:50Z: Update 10.",
  ]);
});

test("a pointer names the issue as its link and the question's first sentence as its words, only Markdown's inline markers escaped, within the summary's limit as shown", () => {
  const pointer = asked(1, 40, "BBP-12", "Use `main`, *release* or [both] at 09:00 if p95 < 200ms, <b>? It decides the branch.");
  assert.equal(
    pointer.summary,
    "I have a question for you on [BBP-12](/plugins/regional-manager/regional-managers/issue/6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10/BBP-12): Use \\`main\\`, \\*release\\* or \\[both\\] at 09:00 if p95 < 200ms, \\<b\\>?",
    "colons and a bare < stay as written",
  );
  assert.equal(visibleText(pointer.summary), "I have a question for you on BBP-12: Use `main`, *release* or [both] at 09:00 if p95 < 200ms, <b>?", "it reads as the question's words");
  assert.deepEqual([pointer.urgency, pointer.about, pointer.asks], ["now", { kind: "issue", issueId: "BBP-12" }, "d1"]);
  const long = asked(2, 40, "BBP-12", `${"word ".repeat(60)}end?`);
  assert.equal(visibleText(long.summary).length, MAX_SUMMARY);
});
