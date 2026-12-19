// When a manager's news goes out to its chat, and where. Pure: the relay reads the facts, and
// server/chat/reply/news.ts sends what this says.
//
// The rule in one line: news never waits for the user's read. Unless the user's message is being
// read, it goes out at once: the manager's plain news as rows of the chat's last message when that is
// the manager's news of any kind (plain, now, or a pointer) the user hasn't read yet, which bb can't
// edit but the plugin's directive draws from the store, so no new message and no push; else as one
// message of its own. A now note, and a pointer to a question, each always start a message of their
// own. While a work turn reads the user's message, news waits, even under a card the manager asked
// meanwhile: the answer that ends the user's turn carries the plain news under it, as rows, so asking
// brings one message, not two, and what is now follows as that turn closes.
import type { News, NoteId } from "../note.ts";

/**
 * The chat as the plan reads it: a work turn reads the user's message, under a card the manager
 * asked meanwhile or none, and news goes under its answer (underAnswer), or as that turn closes; or
 * the turn is free of the user's message, and news goes out now, above a card that holds the turn if
 * one does. `unread`: the chat's last message when it is the manager's news, of any kind, the user
 * hasn't read since it was posted (null: none such, or the user was just here, as a turn closes).
 */
export type ChatView = { turn: "reading" } | { turn: "free"; unread: NoteId | null };

/** The chat as a turn closes, or the user's part of it under a card: the user was just here, and bb marked it read as they sent, so nothing joins. */
export const CLOSING: ChatView = { turn: "free", unread: null };

/**
 * How the waiting news goes out now: the plain news that joins the unread news message as rows (null:
 * none joins), and the messages posted, each its notes, in order: the plain news that joins nothing,
 * then each now note and pointer alone. why the urgent ones last: each pushes, and the newest push is
 * the one the phone shows on top. None while a work turn reads the user's message.
 */
export type NewsPlan = { joins: { message: NoteId; notes: readonly [News, ...News[]] } | null; posts: readonly (readonly [News, ...News[]])[] };

export function planned(waiting: readonly News[], chat: ChatView): NewsPlan {
  if (chat.turn === "reading") return { joins: null, posts: [] };
  const [first, ...rest] = waiting.filter((note) => !isNow(note));
  const alone = waiting.filter(isNow).map((note): [News] => [note]);
  if (first === undefined) return { joins: null, posts: alone };
  return chat.unread === null ? { joins: null, posts: [[first, ...rest], ...alone] } : { joins: { message: chat.unread, notes: [first, ...rest] }, posts: alone };
}

/**
 * The waiting news an answer to the user's message carries under it, as rows: the manager's plain
 * news, when the answer is the `last` the user's turn waits on; else none, and it goes as that turn
 * closes (planned, with no unread message). why never a now note or a pointer: each keeps a message of its own,
 * which leads with it and pushes (BBP-305). why only the last answer: a turn that waits on another
 * of the user's messages closes on that one's answer.
 */
export function underAnswer(waiting: readonly News[], last: boolean): readonly News[] {
  return last ? waiting.filter((note) => !isNow(note)) : [];
}

const isNow = (note: News): boolean => note.urgency === "now";
