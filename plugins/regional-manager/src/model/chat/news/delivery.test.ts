import assert from "node:assert/strict";
import { test } from "node:test";
import { noteIdSchema, type News } from "../note.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { due, type ChatView } from "./delivery.ts";

// When waiting news goes out: never into a turn reading the user's message; all of it into the turn
// a question's card holds once any of it is now; everything as such a turn closes; and, with no turn
// held, everything once the user has read the chat or any of it is now.

const note = (n: number, urgency: News["urgency"]): News => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at: n * 60_000,
  unreadSummary: null,
});

const news1 = note(1, "news");
const news2 = note(2, "news");
const now3 = note(3, "now");

const ROWS: { view: ChatView; waiting: News[]; due: News[] }[] = [
  { view: { turn: "none", read: true }, waiting: [], due: [] },
  { view: { turn: "none", read: true }, waiting: [news1, news2], due: [news1, news2] },
  { view: { turn: "none", read: false }, waiting: [news1, news2], due: [] },
  { view: { turn: "none", read: false }, waiting: [news1, news2, now3], due: [news1, news2, now3] },
  { view: { turn: "none", read: false }, waiting: [now3], due: [now3] },
  { view: { turn: "reading" }, waiting: [news1, now3], due: [] },
  { view: { turn: "card" }, waiting: [news1, news2], due: [] },
  { view: { turn: "card" }, waiting: [news1, now3, news2], due: [news1, now3, news2] },
  { view: { turn: "closing" }, waiting: [news1, now3], due: [news1, now3] },
  { view: { turn: "closing" }, waiting: [], due: [] },
];

for (const row of ROWS) {
  const summaries = (notes: News[]) => notes.map(({ summary }) => summary).join(", ") || "nothing";
  test(`${JSON.stringify(row.view)} with ${summaries(row.waiting)} waiting sends ${summaries(row.due)}`, () => {
    assert.deepEqual(due(row.waiting, row.view), row.due);
  });
}

