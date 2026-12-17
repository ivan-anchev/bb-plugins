import assert from "node:assert/strict";
import { test } from "node:test";
import { idsOfDirective, noteIdSchema, type News } from "../note.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { composed, rows, span } from "./batch.ts";

// A batch reads as one message: one note leads with its own summary; several with the newest now
// note's line over all of them, or with the newest note's summary when none is now. Under it one
// directive line names every note in row order, now notes first, then newest first. It is keyed by
// its oldest note, so a retry names the same item.

const note = (n: number, urgency: News["urgency"], minute: number, unreadSummary: string | null = `Line over all, as of ${n}.`): News => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at: minute * 60_000,
  unreadSummary,
});

const a = note(1, "news", 10);
const b = note(2, "news", 20);
const c = note(3, "now", 15);
const d = note(4, "now", 25);

const ROWS: { notes: [News, ...News[]]; rows: News[]; lead: string }[] = [
  { notes: [a], rows: [a], lead: "Update 1." },
  { notes: [a, b], rows: [b, a], lead: "Update 2." },
  { notes: [b, a], rows: [b, a], lead: "Update 2." },
  { notes: [a, c, b], rows: [c, b, a], lead: "Line over all, as of 3." },
  { notes: [a, c, b, d], rows: [d, c, b, a], lead: "Line over all, as of 4." },
];

for (const row of ROWS) {
  const names = (notes: News[]) => notes.map(({ summary }) => summary).join(", ");
  test(`${names(row.notes)} as rows: ${names(row.rows)}; the message leads with ${row.lead}`, () => {
    assert.deepEqual(rows(row.notes), row.rows);
    const { key, markdown } = composed(row.notes);
    const [lead, directive, ...more] = markdown.split("\n\n");
    assert.equal(lead, row.lead);
    assert.deepEqual(idsOfDirective(/^::rm-notes\{ids="([^"]+)"\}$/.exec(directive ?? "")?.[1]), row.rows.map(({ id }) => id));
    assert.deepEqual(more, []);
    assert.equal(key, `news-${a.id}`, "keyed by the oldest note");
  });
}

test("a now note that wrote no line leads its batch with its own summary", () => {
  const unlined = note(5, "now", 30, null);
  assert.equal(composed([a, unlined]).markdown.split("\n\n")[0], "Update 5.");
});

test("a batch's facts count its notes and span the oldest to the newest", () => {
  assert.deepEqual(span([b, a, c]), { count: 3, from: a.at, to: b.at });
  assert.deepEqual(span([c]), { count: 1, from: c.at, to: c.at });
});
