import assert from "node:assert/strict";
import { test } from "node:test";
import { idsOfDirective, noteIdSchema, type News } from "../note.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { composed, rows, span } from "./batch.ts";

// A batch reads as one message: its first paragraph is the now note's summary when it has one, else
// the newest note's; under it one directive line names every note in row order, now notes first,
// then newest first. It is keyed by its oldest note, so a retry names the same item.

const note = (n: number, urgency: News["urgency"], minute: number): News => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at: minute * 60_000,
});

const a = note(1, "news", 10);
const b = note(2, "news", 20);
const c = note(3, "now", 15);
const d = note(4, "now", 25);

const ROWS: { notes: [News, ...News[]]; rows: News[] }[] = [
  { notes: [a], rows: [a] },
  { notes: [a, b], rows: [b, a] },
  { notes: [b, a], rows: [b, a] },
  { notes: [a, c, b], rows: [c, b, a] },
  { notes: [a, c, b, d], rows: [d, c, b, a] },
];

for (const row of ROWS) {
  const names = (notes: News[]) => notes.map(({ summary }) => summary).join(", ");
  test(`${names(row.notes)} as rows: ${names(row.rows)}; the message leads with ${row.rows[0]?.summary}`, () => {
    assert.deepEqual(rows(row.notes), row.rows);
    const { key, markdown } = composed(row.notes);
    const [lead, directive, ...more] = markdown.split("\n\n");
    assert.equal(lead, row.rows[0]?.summary);
    assert.deepEqual(idsOfDirective(/^::rm-notes\{ids="([^"]+)"\}$/.exec(directive ?? "")?.[1]), row.rows.map(({ id }) => id));
    assert.deepEqual(more, []);
    assert.equal(key, `news-${a.id}`, "keyed by the oldest note");
  });
}

test("a batch's facts count its notes and span the oldest to the newest", () => {
  assert.deepEqual(span([b, a, c]), { count: 3, from: a.at, to: b.at });
  assert.deepEqual(span([c]), { count: 1, from: c.at, to: c.at });
});
