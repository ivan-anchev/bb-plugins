// News: what a manager writes to its chat on a wake, sent as model/chat/news/delivery.ts says: the
// plain news as rows of the chat's unread news message, or as one message of its own
// (model/chat/news/batch.ts), and each now note and pointer alone. The relay holds each chat's serial path and its turn, and calls this
// inside that path: on a new note, as an answer ends the user's turn, which carries what waits under
// it, as a chat turn closes, and on the chats' tick, so a missed event or a restart only delays
// news, never loses it. As the Chat switch goes off, all of it goes out, due or not.
//
// A question on one of the manager's issues waits here too, as the line pointing to it
// (model/chat/news/pointer.ts), made as it goes out, for as long as the question is open. The
// plugin's own question at an issue's cap also lapses as its issue closes, which only the issues'
// views tell (rounds/cap.ts stillWaits): its pointer goes out only from a delivery that judged it
// on them (`capsJudged`), and the relay takes back one that lapsed.
//
// The chat's unread news message is its last message, when that is the manager's news of any kind,
// plain, now or a pointer, posted after bb's lastReadAt for the chat. News that joins it changes no message bb holds: the store
// files it under that message, and the app's read of the message's notes is told it is stale, so
// the open chat draws the new row at once, with no new message and no push.
import { idsInMessage, newNoteId, type News, type NoteId } from "../../../model/chat/note.ts";
import { composed, type Batch } from "../../../model/chat/news/batch.ts";
import { delivery, underAnswer, type ChatView, type Delivery } from "../../../model/chat/news/delivery.ts";
import { pointerOf } from "../../../model/chat/news/pointer.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Store } from "../../store/store.ts";
import { lastMessage, type WorkEventsBb } from "../work-events.ts";

/** The part of bb news reads: a chat's read mark and its last message, and the plugin's id, which an issue's link names. */
export type NewsBb = Pick<WorkEventsBb, "sdk"> & { pluginId: string; sdk: { threads: { get(args: { threadId: string }): Promise<{ lastReadAt: number | null }> } } };

type Deps = {
  bb: NewsBb;
  store: Pick<Store, "waitingNotes" | "owedPointers" | "newsSentSince" | "markPosted" | "joinMessage" | "newsMessage">;
  now(): number;
  /** The app's read of the notes of the message kept under `id` is stale: news joined it (contract.ts noteTag). */
  refreshNote(id: NoteId): void;
};

/** Whether the delivery judged the owed pointers to cap questions on the issues' views as they are now, so those still owed go out too. */
export type CapsJudged = boolean;

/** The manager's news the user hasn't read: sent since their last read, and still waiting. */
export type Unread = { sent: readonly News[]; waiting: readonly News[] };

/** The chat as the user left it: when they last read it, and the unread news message it ends on (null: none). */
export type Seen = { lastReadAt: number; unread: NoteId | null };

/** What a delivery sent: the notes that joined the chat's unread news message as rows, and those posted in messages of their own. */
export type Delivered = { joined: readonly News[]; posted: readonly News[] };

export function createNews({ bb, store, now, refreshNote }: Deps) {
  /**
   * Sends what `planned` says: the rows that join first, as the chat ends on their message, then each
   * message, shown with `show`; what went out. why each its own transaction: a message shown stays
   * shown, so one that fails leaves only itself and those after it waiting, for the next delivery.
   */
  function sent({ joins, posts }: Delivery, show: (batch: Batch) => void): Delivered {
    if (joins !== null) join(joins.notes, joins.message);
    for (const notes of posts) post(notes, show);
    return { joined: joins?.notes ?? [], posted: posts.flat() };
  }

  /** Sends `notes` as one message, shown with `show`. why stamped and shown in one transaction: a show that throws leaves them waiting, and a stamp that fails shows nothing. */
  function post(notes: readonly [News, ...News[]], show: (batch: Batch) => void): void {
    const batch = composed(notes);
    store.markPosted(notes, { at: now(), message: batch.id }, () => show(batch));
  }

  /** Files `notes` as rows of the message kept under `message`, then tells the app's read of it to draw them. */
  function join(notes: readonly News[], message: NoteId): void {
    store.joinMessage(notes, { at: now(), message });
    refreshNote(message);
  }

  /**
   * What waits to go out in the manager's chat, oldest first: its news, and a pointer to each
   * question its chat owes one, minted anew on each read and kept only as it is posted; to a cap
   * question only once `caps` judged it still waits.
   */
  function waiting({ coordinatorId }: Chat, caps: CapsJudged): News[] {
    const pointers = store
      .owedPointers(coordinatorId)
      .filter(({ cap }) => cap === null || caps)
      .map((asked) => pointerOf(bb.pluginId, coordinatorId, asked, newNoteId()));
    return [...store.waitingNotes(coordinatorId), ...pointers].sort((a, b) => a.at - b.at);
  }

  return {
    /** The chat as the user left it, read from bb. */
    async seen(chat: Chat): Promise<Seen> {
      const [{ lastReadAt }, last] = await Promise.all([bb.sdk.threads.get({ threadId: chat.threadId }), lastMessage(bb, chat.threadId)]);
      // why 0: bb has no read of a chat the user never opened.
      const readAt = lastReadAt ?? 0;
      const message = last === null ? null : store.newsMessage(chat.coordinatorId, idsInMessage(last));
      return { lastReadAt: readAt, unread: message !== null && message.postedAt > readAt ? message.id : null };
    },

    /** Sends the chat's waiting news as `view` lets it out (delivery.ts): rows of its unread news message, and messages shown with `show`. */
    send: (chat: Chat, view: ChatView, caps: CapsJudged, show: (batch: Batch) => void): Delivered => sent(delivery(waiting(chat, caps), view), show),

    /** The chat's waiting news an answer that is the `last` the user's turn waits on carries under it (delivery.ts underAnswer); the relay posts them as one message. */
    underAnswer: (chat: Chat, last: boolean, caps: CapsJudged): readonly News[] => underAnswer(waiting(chat, caps), last),

    /** Sends all of the chat's waiting news, shown with `show`, as a closing turn would, as the Chat switch goes off: the plain news as one message, each now note and pointer alone. */
    flush: (chat: Chat, caps: CapsJudged, show: (batch: Batch) => void): Delivered => sent(delivery(waiting(chat, caps), { turn: "closing" }), show),

    /** The manager's news the user hasn't read, each oldest first: sent since their last read, and waiting. */
    unread: (chat: Chat, { lastReadAt }: Seen, caps: CapsJudged): Unread => ({ sent: store.newsSentSince(chat.coordinatorId, lastReadAt), waiting: waiting(chat, caps) }),
  };
}
