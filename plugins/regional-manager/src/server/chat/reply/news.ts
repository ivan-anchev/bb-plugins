// News: what a manager writes to its chat on a wake, sent when model/chat/news/delivery.ts says it
// is due, several notes as one message (model/chat/news/batch.ts). The relay holds each chat's serial
// path and its turn, and calls this inside that path: on a new note, as an answer ends the user's
// turn, which carries what waits under it, as bb says the user read the chat
// (experimental_thread.read), as a chat turn closes, and on the chats' tick, so a missed event or a
// restart only delays news, never loses it. As the Chat switch goes off, all of it goes
// out, due or not.
//
// A question on one of the manager's issues waits here too, as the line pointing to it
// (model/chat/news/pointer.ts), made as it goes out, for as long as the question is open. The
// plugin's own question at an issue's cap also lapses as its issue closes, which only the issues'
// views tell (rounds/cap.ts stillWaits): its pointer goes out only from a delivery that judged it
// on them (`capsJudged`), and the relay takes back one that lapsed.
//
// Whether the user has read the chat is bb's lastReadAt >= latestAttentionAt, and no news posted
// since lastReadAt. why the second half: bb counts a message it was just given only once the turn
// lands, so without it a burst of two notes would post two unread messages (graft 1).
import { newNoteId, type News } from "../../../model/chat/note.ts";
import { composed, type Batch } from "../../../model/chat/news/batch.ts";
import { due, underAnswer, type ChatView } from "../../../model/chat/news/delivery.ts";
import { pointerOf } from "../../../model/chat/news/pointer.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Store } from "../../store/store.ts";

/** The part of bb news reads: a chat's read state, and the plugin's id, which an issue's link names. */
export type NewsBb = { pluginId: string; sdk: { threads: { get(args: { threadId: string }): Promise<{ lastReadAt: number | null; latestAttentionAt: number }> } } };

type Deps = { bb: NewsBb; store: Pick<Store, "waitingNotes" | "owedPointers" | "newsSentSince" | "markPosted">; now(): number };

/** Whether the delivery judged the owed pointers to cap questions on the issues' views as they are now, so those still owed go out too. */
export type CapsJudged = boolean;

/** The manager's news the user hasn't read: sent since their last read, and still waiting. */
export type Unread = { sent: readonly News[]; waiting: readonly News[] };

/** The chat as the user left it: whether they have read all of it, and when they last read it. */
export type Seen = { read: boolean; lastReadAt: number };

export function createNews({ bb, store, now }: Deps) {
  /**
   * Sends `notes` as one message, shown with `show`; the notes sent. why stamped and shown in one
   * transaction: a show that throws leaves them waiting, and the stamp is in place before bb counts
   * the message, which the read gate leans on.
   */
  function post(notes: readonly News[], show: (batch: Batch) => void): readonly News[] {
    const [first, ...rest] = notes;
    if (first === undefined) return [];
    const batch = composed([first, ...rest]);
    store.markPosted(notes, now(), () => show(batch));
    return notes;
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
      const { lastReadAt, latestAttentionAt } = await bb.sdk.threads.get({ threadId: chat.threadId });
      // why 0: bb has no read of a chat the user never opened.
      const readAt = lastReadAt ?? 0;
      return { read: readAt >= latestAttentionAt && store.newsSentSince(chat.coordinatorId, readAt).length === 0, lastReadAt: readAt };
    },

    /** Sends the chat's waiting news that is due in `view` as one message, shown with `show`; the notes sent. */
    send: (chat: Chat, view: ChatView, caps: CapsJudged, show: (batch: Batch) => void): readonly News[] => post(due(waiting(chat, caps), view), show),

    /** The chat's waiting news an answer that is the `last` the user's turn waits on carries under it (delivery.ts underAnswer); the relay posts them as one message. */
    underAnswer: (chat: Chat, last: boolean, caps: CapsJudged): readonly News[] => underAnswer(waiting(chat, caps), last),

    /** Sends all of the chat's waiting news as one message, shown with `show`, due or not, as the Chat switch goes off; the notes sent. */
    flush: (chat: Chat, caps: CapsJudged, show: (batch: Batch) => void): readonly News[] => post(waiting(chat, caps), show),

    /** The manager's news the user hasn't read, each oldest first: sent since their last read, and waiting. */
    unread: (chat: Chat, { lastReadAt }: Seen, caps: CapsJudged): Unread => ({ sent: store.newsSentSince(chat.coordinatorId, lastReadAt), waiting: waiting(chat, caps) }),
  };
}
