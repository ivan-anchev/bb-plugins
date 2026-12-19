import assert from "node:assert/strict";
import { test } from "node:test";
import { noteIdSchema, type News, type NoteId } from "../note.ts";
import { decisionIdSchema } from "../../decision.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { due, joins, type ChatView } from "./delivery.ts";
import { pointerOf } from "./pointer.ts";

// When news goes out, and where: never into a turn reading the user's message; all of it into the
// turn a question's card holds once any of it is now; everything as such a turn closes; and, with no
// turn held, everything at once, read or not. It joins the chat's unread news message as rows only
// with no turn held and no now note or pointer among it; else it is a message of its own.

const note = (n: number, urgency: News["urgency"]): Extract<News, { asks: null }> => ({
  id: idOf(n),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at: n * 60_000,
  about: null,
  asks: null,
});
function idOf(n: number): NoteId {
  return noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
}

const news1 = note(1, "news");
const news2 = note(2, "news");
const now3 = note(3, "now");
const pointer4 = pointerOf("regional-manager", news1.coordinatorId, { id: decisionIdSchema.parse("d4"), issueId: issueIdSchema.parse("BBP-4"), question: "Cap images?", askedAt: 4 * 60_000 }, idOf(4));
/** The chat's last message: unread news, kept under its oldest note. */
const UNREAD = idOf(0);

const ROWS: { view: ChatView; waiting: News[]; due: News[]; joins: NoteId | null }[] = [
  { view: { turn: "none", unread: null }, waiting: [], due: [], joins: null },
  { view: { turn: "none", unread: null }, waiting: [news1, news2], due: [news1, news2], joins: null },
  { view: { turn: "none", unread: UNREAD }, waiting: [news1, news2], due: [news1, news2], joins: UNREAD },
  { view: { turn: "none", unread: UNREAD }, waiting: [news1, news2, now3], due: [news1, news2, now3], joins: null },
  { view: { turn: "none", unread: UNREAD }, waiting: [now3], due: [now3], joins: null },
  { view: { turn: "none", unread: UNREAD }, waiting: [pointer4], due: [pointer4], joins: null },
  { view: { turn: "reading" }, waiting: [news1, now3], due: [], joins: null },
  { view: { turn: "card" }, waiting: [news1, news2], due: [], joins: null },
  { view: { turn: "card" }, waiting: [news1, now3, news2], due: [news1, now3, news2], joins: null },
  { view: { turn: "closing" }, waiting: [news1, now3], due: [news1, now3], joins: null },
  { view: { turn: "closing" }, waiting: [news1], due: [news1], joins: null },
  { view: { turn: "closing" }, waiting: [], due: [], joins: null },
];

for (const row of ROWS) {
  const summaries = (notes: News[]) => notes.map(({ summary }) => summary).join(", ") || "nothing";
  test(`${JSON.stringify(row.view)} with ${summaries(row.waiting)} waiting sends ${summaries(row.due)}${row.joins === null ? "" : " as rows of the unread message"}`, () => {
    const sent = due(row.waiting, row.view);
    assert.deepEqual([sent, joins(sent, row.view)], [row.due, row.joins]);
  });
}

test("nothing is held for the reader: with no turn held, every waiting note goes out whether the chat is read or not", () => {
  for (const unread of [null, UNREAD]) assert.deepEqual(due([news1, news2, now3, pointer4], { turn: "none", unread }), [news1, news2, now3, pointer4]);
});
