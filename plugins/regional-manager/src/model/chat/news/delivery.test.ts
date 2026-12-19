import assert from "node:assert/strict";
import { test } from "node:test";
import { noteIdSchema, type News, type NoteId } from "../note.ts";
import { decisionIdSchema } from "../../decision.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { delivery, underAnswer, type ChatView, type Delivery } from "./delivery.ts";
import { pointerOf } from "./pointer.ts";

// How news goes out: never on its own while a work turn reads the user's message; otherwise at
// once, read or not, a question's card or none. The manager's plain news joins the chat's unread
// news message, of any kind, as rows, or goes out as one message of its own; each now note and
// pointer goes out alone, after it, never with anything else. Nothing joins as a turn closes.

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

const none = (unread: NoteId | null): ChatView => ({ turn: "none", unread });
const card = (unread: NoteId | null): ChatView => ({ turn: "card", unread });

const ROWS: { view: ChatView; waiting: News[]; goes: Delivery }[] = [
  { view: none(null), waiting: [], goes: { joins: null, posts: [] } },
  { view: none(null), waiting: [news1, news2], goes: { joins: null, posts: [[news1, news2]] } },
  { view: none(UNREAD), waiting: [news1, news2], goes: { joins: { message: UNREAD, notes: [news1, news2] }, posts: [] } },
  { view: none(UNREAD), waiting: [news1, news2, now3], goes: { joins: { message: UNREAD, notes: [news1, news2] }, posts: [[now3]] } },
  { view: none(null), waiting: [news1, now3, pointer4], goes: { joins: null, posts: [[news1], [now3], [pointer4]] } },
  { view: none(UNREAD), waiting: [now3], goes: { joins: null, posts: [[now3]] } },
  { view: none(UNREAD), waiting: [pointer4, now3], goes: { joins: null, posts: [[pointer4], [now3]] } },
  { view: { turn: "reading" }, waiting: [news1, now3], goes: { joins: null, posts: [] } },
  { view: card(null), waiting: [news1, news2], goes: { joins: null, posts: [[news1, news2]] } },
  { view: card(UNREAD), waiting: [news1, now3], goes: { joins: { message: UNREAD, notes: [news1] }, posts: [[now3]] } },
  { view: { turn: "closing" }, waiting: [news1, now3, news2], goes: { joins: null, posts: [[news1, news2], [now3]] } },
  { view: { turn: "closing" }, waiting: [], goes: { joins: null, posts: [] } },
];

for (const row of ROWS) {
  const summaries = (notes: readonly News[]) => notes.map(({ summary }) => summary).join(", ") || "nothing";
  test(`${JSON.stringify(row.view)} with ${summaries(row.waiting)} waiting: ${row.goes.joins === null ? "" : `${summaries(row.goes.joins.notes)} join the unread message; `}${row.goes.posts.map((notes) => `[${summaries(notes)}]`).join(" ") || "no message"}`, () => {
    assert.deepEqual(delivery(row.waiting, row.view), row.goes);
  });
}

test("nothing is held for the reader: unless the user's message is being read, every waiting note goes out, whether the chat is read or not", () => {
  const sent = ({ joins, posts }: Delivery) => [...(joins?.notes ?? []), ...posts.flat()];
  for (const view of [none(null), none(UNREAD), card(null), card(UNREAD), { turn: "closing" } as const]) assert.deepEqual(new Set(sent(delivery([news1, news2, now3, pointer4], view))), new Set([news1, news2, now3, pointer4]));
});

test("an answer that ends the user's turn carries the plain news under it, never a now note or a pointer; one that doesn't end it carries nothing", () => {
  assert.deepEqual(underAnswer([news1, now3, news2, pointer4], true), [news1, news2]);
  assert.deepEqual(underAnswer([news1, now3], false), []);
});
