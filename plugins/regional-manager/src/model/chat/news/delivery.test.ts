import assert from "node:assert/strict";
import { test } from "node:test";
import { noteIdSchema, type News } from "../note.ts";
import { decisionIdSchema } from "../../decision.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { due, lineNeeded, type ChatView } from "./delivery.ts";
import { pointerOf } from "./pointer.ts";

// When waiting news goes out: never into a turn reading the user's message; all of it into the turn
// a question's card holds once any of it is now; everything as such a turn closes; and, with no turn
// held, everything once the user has read the chat or any of it is now.

const note = (n: number, urgency: News["urgency"]): Extract<News, { asks: null }> => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at: n * 60_000,
  about: null,
  unreadSummary: null,
  asks: null,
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


// Whether a new note needs the manager's line: over a batch, when it goes out, or waits, with other
// waiting notes; over itself, when it waits alone while news sent is unread; never when it goes out
// alone, which leads with its own summary.

const sent0 = note(0, "news");
const pointer4 = pointerOf("regional-manager", news1.coordinatorId, { id: decisionIdSchema.parse("d4"), issueId: issueIdSchema.parse("BBP-4"), question: "Cap images?", askedAt: 4 * 60_000 }, noteIdSchema.parse("reply-00000000-0000-4000-8000-000000000004"));
const LINES: { label: string; note: News; sent: News[]; waiting: News[]; view: ChatView; needs: "batch" | "unread" | null }[] = [
  { label: "news to a read chat goes out alone", note: news2, sent: [], waiting: [], view: { turn: "none", read: true }, needs: null },
  { label: "news while a message of news is unread waits alone", note: news2, sent: [sent0], waiting: [], view: { turn: "none", read: false }, needs: "unread" },
  { label: "news while news waits will go out with it", note: news2, sent: [sent0], waiting: [news1], view: { turn: "none", read: false }, needs: "batch" },
  { label: "a now note with nothing waiting goes out alone, though news is unread", note: now3, sent: [sent0], waiting: [], view: { turn: "none", read: false }, needs: null },
  { label: "a now note carries what waits", note: now3, sent: [], waiting: [news1, news2], view: { turn: "none", read: false }, needs: "batch" },
  { label: "news behind a card, with nothing unread, waits alone and needs none", note: news2, sent: [], waiting: [], view: { turn: "card" }, needs: null },
  { label: "news as a turn closes goes out with what waits", note: news2, sent: [], waiting: [news1], view: { turn: "closing" }, needs: "batch" },
  { label: "news in the user's turn with only a pointer waiting: the pointer leads, so no line is read", note: news2, sent: [], waiting: [pointer4], view: { turn: "reading" }, needs: null },
  { label: "news with a pointer and the manager's news waiting still needs its line", note: news2, sent: [], waiting: [pointer4, news1], view: { turn: "reading" }, needs: "batch" },
];

for (const row of LINES) {
  test(`lineNeeded: ${row.label}: ${row.needs ?? "none"}`, () => assert.equal(lineNeeded(row.note, { sent: row.sent, waiting: row.waiting }, row.view), row.needs));
}
