// When a manager's waiting news goes out to its chat. Pure: the relay reads the facts, and
// server/chat/reply/news.ts sends what this says is due.
//
// The rule in one line: news waits while the user has news from this manager unread; a reply to
// the user, and anything marked now, never waits. So someone away has at most one unread news
// message, and one push, from a manager, and someone reading the chat sees news as it comes: bb
// counts it read as it lands, so the next one is due at once. A now note carries everything that
// waits out with it, in one message and one push. An answer that ends the user's turn carries the
// news that waits under it, as rows, so asking while news waits brings one message, not two.
import type { News } from "../note.ts";

/**
 * The chat as delivery reads it: what holds its turn, and, with nothing holding it, whether the user
 * has read everything in it (bb's lastReadAt >= latestAttentionAt, and no news posted since).
 */
export type ChatView =
  /** A work turn reads the user's message: news goes under its answer (underAnswer), or as that turn closes. */
  | { turn: "reading" }
  /** A question's card holds the turn open, waiting on the user's answer. */
  | { turn: "card" }
  /** The turn that read the user's message, or held a card, is closing now: the user was just here. */
  | { turn: "closing" }
  | { turn: "none"; read: boolean };

/** The waiting notes that go out now, as one message; none: they keep waiting. */
export function due(waiting: readonly News[], chat: ChatView): readonly News[] {
  switch (chat.turn) {
    // why not into the user's turn: a message there before its reply folds into bb's "Worked for" row, which keeps only the turn's last message open.
    case "reading":
      return [];
    // why into the card's turn: bb draws a message there above the card while it waits (BBP-262); a now note carries what waits, as anywhere.
    case "card":
      return waiting.some(isNow) ? waiting : [];
    case "closing":
      return waiting;
    // why everything with a now note: one message and one push that names all of it (d147 on BBP-256).
    case "none":
      return chat.read || waiting.some(isNow) ? waiting : [];
    default:
      return chat satisfies never;
  }
}

/**
 * The waiting news an answer to the user's message carries under it, as rows: all of it, when the
 * answer is the `last` the user's turn waits on and none of it is now; else none, and it goes as
 * that turn closes (due, closing), led by what is now. why not with a now note or a pointer among
 * it: each keeps a message of its own, which leads with it and pushes (BBP-305). why only the last
 * answer: a turn that waits on another of the user's messages closes on that one's answer.
 */
export function underAnswer(waiting: readonly News[], last: boolean): readonly News[] {
  return last && !waiting.some(isNow) ? waiting : [];
}

/**
 * Whether a new note needs the manager's line over the news it goes out with (`unreadSummary`), and
 * why: it goes out now, or will wait, together with other waiting notes, and the line leads that
 * message ("batch"); or it waits alone while news the manager sent is unread ("unread"), when the
 * line covers it alone. null: it goes out alone, and leads with its own summary, so no line is read.
 * why never for a lone note going out: its own summary is its message's first paragraph. why the
 * manager's waiting notes alone: a pointer to a question (pointer.ts) leads its message with its own
 * line, so one waiting asks the manager for no line that would be read.
 */
export function lineNeeded(note: News, { sent, waiting }: { sent: readonly News[]; waiting: readonly News[] }, chat: ChatView): "batch" | "unread" | null {
  if (waiting.some(({ asks }) => asks === null)) return "batch";
  return due([note], chat).length === 0 && sent.length > 0 ? "unread" : null;
}

const isNow = (note: News): boolean => note.urgency === "now";
