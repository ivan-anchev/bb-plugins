// When a manager's news goes out to its chat, and where. Pure: the relay reads the facts, and
// server/chat/reply/news.ts sends what this says is due.
//
// The rule in one line: news never waits for the user's read. With no turn held, it goes out at
// once: as rows of the chat's last message when that is news the user hasn't read yet, which bb
// can't edit but the plugin's directive draws from the store, so no new message and no push; else
// as a message of its own. A now note, and a pointer to a question, always lead a message of their
// own, carrying anything waiting with them. Only a turn held open waits: an answer that ends the
// user's turn carries the news under it, as rows, so asking brings one message, not two; a turn a
// question's card holds lets news out as it closes, unless any of it is now.
import type { News, NoteId } from "../note.ts";

/**
 * The chat as delivery reads it: what holds its turn, and, with nothing holding it, the chat's last
 * message when it is the manager's news the user hasn't read since it was posted (null: none such).
 */
export type ChatView =
  /** A work turn reads the user's message: news goes under its answer (underAnswer), or as that turn closes. */
  | { turn: "reading" }
  /** A question's card holds the turn open, waiting on the user's answer. */
  | { turn: "card" }
  /** The turn that read the user's message, or held a card, is closing now: the user was just here. */
  | { turn: "closing" }
  | { turn: "none"; unread: NoteId | null };

/** The waiting notes that go out now; none: a turn holds them. */
export function due(waiting: readonly News[], chat: ChatView): readonly News[] {
  switch (chat.turn) {
    // why not into the user's turn: a message there before its reply folds into bb's "Worked for" row, which keeps only the turn's last message open.
    case "reading":
      return [];
    // why into the card's turn: bb draws a message there above the card while it waits (BBP-262); a now note carries what waits, as anywhere.
    case "card":
      return waiting.some(isNow) ? waiting : [];
    case "closing":
    case "none":
      return waiting;
    default:
      return chat satisfies never;
  }
}

/**
 * The message `notes` join as rows: the chat's unread news message it ends on, when every one of
 * them is the manager's plain news; null: they go out as a message of their own. why never a now
 * note or a pointer: each leads a message of its own, which pushes (d147 on BBP-256). why never as a
 * turn closes: the user was just here, and bb marked the chat read as they sent.
 */
export const joins = (notes: readonly News[], chat: ChatView): NoteId | null =>
  chat.turn === "none" && chat.unread !== null && notes.length > 0 && !notes.some(isNow) ? chat.unread : null;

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

const isNow = (note: News): boolean => note.urgency === "now";
