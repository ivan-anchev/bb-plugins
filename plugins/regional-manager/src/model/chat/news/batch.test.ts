import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { idsOfDirective, MAX_SUMMARY, noteIdSchema, visibleText, type News } from "../note.ts";
import { decisionIdSchema } from "../../decision.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { composed, rows, span, unreadList } from "./batch.ts";
import { pointerOf } from "./pointer.ts";
import type { Subject } from "./subject.ts";

// A batch reads as one message: one note leads with its own summary; several with the line of the
// first row's note, the manager's over all of them. Under it one directive line names every note,
// row by row. Rows fold the notes by subject, case set aside: rows with a now update first, then
// newest first; in a row, the latest update, and the ones it replaced, newest first. A note about
// nothing is a row of its own. It is keyed by its oldest note, so a retry names the same item.

const issue = (id: string): Subject => ({ kind: "issue", issueId: issueIdSchema.parse(id) });
const words = (text: string): Subject => ({ kind: "words", words: text });

const note = (n: number, urgency: News["urgency"], minute: number, about: Subject | null = null, unreadSummary: string | null = `Line over all, as of ${n}.`): Extract<News, { asks: null }> => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at: minute * 60_000,
  about,
  unreadSummary,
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
const ROWS: { label: string; notes: [News, ...News[]]; rows: Row[]; lead: string }[] = [
  { label: "one note leads with its own summary", notes: [a], rows: [{ latest: a, earlier: [] }], lead: "Update 1." },
  { label: "two subjects: newest first, led by the newest's line", notes: [a, b], rows: [{ latest: b, earlier: [] }, { latest: a, earlier: [] }], lead: "Line over all, as of 2." },
  { label: "the order they come in doesn't count", notes: [b, a], rows: [{ latest: b, earlier: [] }, { latest: a, earlier: [] }], lead: "Line over all, as of 2." },
  { label: "a now row comes first, and the newest line leads, written after it", notes: [a, c, b], rows: [{ latest: c, earlier: [] }, { latest: b, earlier: [] }, { latest: a, earlier: [] }], lead: "Line over all, as of 2." },
  { label: "a now note that waited with no line comes first; the later note's line leads", notes: [note(11, "now", 15, issue("BBP-9"), null), b], rows: [{ latest: note(11, "now", 15, issue("BBP-9"), null), earlier: [] }, { latest: b, earlier: [] }], lead: "Line over all, as of 2." },
  { label: "a later update on a subject replaces the earlier in its row", notes: [a, b, e], rows: [{ latest: e, earlier: [a] }, { latest: b, earlier: [] }], lead: "Line over all, as of 5." },
  { label: "words fold with case set aside", notes: [f, g, b], rows: [{ latest: g, earlier: [f] }, { latest: b, earlier: [] }], lead: "Line over all, as of 7." },
  { label: "notes about nothing are rows of their own, never replaced", notes: [h, d, a], rows: [{ latest: d, earlier: [] }, { latest: a, earlier: [] }, { latest: h, earlier: [] }], lead: "Line over all, as of 4." },
  { label: "the newest line leads though an older now row is first", notes: [d, e], rows: [{ latest: d, earlier: [] }, { latest: e, earlier: [] }], lead: "Line over all, as of 5." },
  { label: "a row with a now update first, even when a later update replaced it", notes: [c, note(9, "news", 40, issue("BBP-9")), b], rows: [{ latest: note(9, "news", 40, issue("BBP-9")), earlier: [c] }, { latest: b, earlier: [] }], lead: "Line over all, as of 9." },
];

for (const row of ROWS) {
  test(`rows and lead: ${row.label}`, () => {
    assert.deepEqual(rows(row.notes), row.rows);
    const { key, markdown } = composed(row.notes);
    const [lead, directive, ...more] = markdown.split("\n\n");
    assert.equal(lead, row.lead);
    assert.deepEqual(
      idsOfDirective(/^::rm-notes\{ids="([^"]+)"\}$/.exec(directive ?? "")?.[1]),
      row.rows.flatMap(({ latest, earlier }) => [latest, ...earlier].map(({ id }) => id)),
    );
    assert.deepEqual(more, []);
    const oldest = row.notes.reduce((first, next) => (next.at < first.at ? next : first));
    assert.equal(key, `news-${oldest.id}`, "keyed by the oldest note");
  });
}

test("of two updates on one subject written at the same moment, the one kept later is the latest; the other goes under Earlier", () => {
  const [kept1, kept2] = [note(14, "news", 50, issue("BBP-12")), note(15, "news", 50, issue("BBP-12"))];
  assert.deepEqual(rows([kept1, kept2]), [{ latest: kept2, earlier: [kept1] }]);
  assert.deepEqual(rows([kept2, kept1]), [{ latest: kept1, earlier: [kept2] }], "the order given is the order kept");
});

test("of two lines written at the same moment, the one kept later leads", () => {
  const [kept1, kept2] = [note(16, "news", 50, issue("BBP-12")), note(17, "news", 50, issue("BBP-14"))];
  assert.equal(composed([kept1, kept2]).markdown.split("\n\n")[0], "Line over all, as of 17.");
  assert.equal(composed([kept2, kept1]).markdown.split("\n\n")[0], "Line over all, as of 16.");
});

test("a batch none of whose notes wrote a line leads with its first row's summary", () => {
  const [one, two] = [note(12, "news", 10, null, null), note(13, "now", 5, null, null)];
  assert.equal(composed([one, two]).markdown.split("\n\n")[0], "Update 13.");
});

test("a lone note leads with its summary, though it wrote a line", () => {
  assert.equal(composed([b]).markdown.split("\n\n")[0], "Update 2.");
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
    waiting: [g, f, note(11, "now", 45, issue("BBP-9"), null)],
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

// The recorded batches of the user's own manager, thr_yy5n7jt7zj, to sequence 38,582: each batch of
// more than one update the chat-noise design's replay (design/a/measure/batches.py) found, with each
// update's time, whether it was now, and the issue its first line names, its subject. No text.
const recordedSchema = z.array(z.array(z.object({ at: z.number(), urgency: z.enum(["news", "now"]), about: issueIdSchema.nullable() })).min(2));
const RECORDED = recordedSchema.parse(JSON.parse(readFileSync(new URL("./fixtures/recorded-batches.json", import.meta.url), "utf8")));

test("the recorded batches replay through rows: 64 updates fold into 51 rows, median 2 a batch, p90 4, max 6", () => {
  let n = 0;
  const counts = RECORDED.map((batch) => rows(batch.map(({ at, urgency, about }) => ({ ...note((n += 1), urgency, 0, about === null ? null : issue(about)), at })))).map((folded) => folded.length);
  const sorted = [...counts].sort((x, y) => x - y);
  const quantile = (p: number) => sorted[Math.round(p * (sorted.length - 1))];

  assert.equal(
    RECORDED.reduce((sum, batch) => sum + batch.length, 0),
    64,
  );
  assert.equal(
    counts.reduce((sum, count) => sum + count, 0),
    51,
  );
  assert.deepEqual([quantile(0.5), quantile(0.9), sorted.at(-1)], [2, 4, 6]);
});

// A pointer to a question (pointer.ts) is a row of its own, first, in the order asked, and leads
// its message with its own line, as the plugin writes no line over the manager's news.
const asked = (n: number, minute: number, issueId: string, question: string) =>
  pointerOf("regional-manager", a.coordinatorId, { id: decisionIdSchema.parse(`d${n}`), issueId: issueIdSchema.parse(issueId), question, askedAt: minute * 60_000 }, noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`));

test("a pointer leads its message with its own line, its row first; waiting news on its issue keeps a row of its own under it", () => {
  const pointer = asked(1, 40, "BBP-12", "Cap images at 640px?");
  const { markdown } = composed([a, b, pointer]);
  assert.equal(markdown.split("\n\n")[0], pointer.summary, "not the manager's newest line");
  assert.deepEqual(rows([a, b, pointer]), [{ latest: pointer, earlier: [] }, { latest: b, earlier: [] }, { latest: a, earlier: [] }]);
});

test("two pointers come first in the order asked, and the first leads", () => {
  const [first, second] = [asked(1, 40, "BBP-12", "Cap images?"), asked(2, 45, "BBP-14", "Drop Node 20?")];
  assert.deepEqual(rows([d, second, first]).map(({ latest }) => latest), [first, second, d]);
  assert.equal(composed([second, first]).markdown.split("\n\n")[0], first.summary);
});

test("a pointer names the issue as its link and the question's first sentence as its words, only Markdown's inline markers escaped, within the summary's limit as shown", () => {
  const pointer = asked(1, 40, "BBP-12", "Use `main`, *release* or [both] at 09:00 if p95 < 200ms, <b>? It decides the branch.");
  assert.equal(
    pointer.summary,
    "I have a question for you on [BBP-12](/plugins/regional-manager/regional-managers/issue/6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10/BBP-12): Use \\`main\\`, \\*release\\* or \\[both\\] at 09:00 if p95 < 200ms, \\<b\\>?",
    "colons and a bare < stay as written",
  );
  assert.equal(visibleText(pointer.summary), "I have a question for you on BBP-12: Use `main`, *release* or [both] at 09:00 if p95 < 200ms, <b>?", "it reads as the question's words");
  assert.deepEqual([pointer.urgency, pointer.about, pointer.unreadSummary, pointer.asks], ["now", { kind: "issue", issueId: "BBP-12" }, null, "d1"]);
  const long = asked(2, 40, "BBP-12", `${"word ".repeat(60)}end?`);
  assert.equal(visibleText(long.summary).length, MAX_SUMMARY);
});
