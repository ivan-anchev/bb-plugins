// News: what a manager writes to its chat on a wake. Each note is a message of its own, in a turn of
// its own, which bb pushes like any turn (the plugin sends no push itself): sent as it is written
// unless a message of the user's is being answered: then it waits, and goes out
// as that turn closes, after the answer, still one message per note, in the order written. The relay
// holds each chat's serial path and its turn, and calls this inside that path: on a new note, as a
// chat turn closes, and on the chats' tick, so a missed event or a restart only delays news, never
// loses it. As the Chat switch goes off, all of it goes out, due or not.
//
// A question on one of the manager's issues waits here too, as the line pointing to it
// (model/chat/news/pointer.ts), made as it goes out, for as long as the question is open. The
// plugin's own question at an issue's cap also lapses as its issue closes, which only the issues'
// views tell (rounds/cap.ts stillWaits): its pointer goes out only from a delivery that judged it
// on them (`capsJudged`), and the relay takes back one that lapsed.
import { newNoteId, type News } from "../../../model/chat/note.ts";
import { pointerOf } from "../../../model/chat/news/pointer.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Store } from "../../store/store.ts";

type Deps = {
  /** The plugin's id, which an issue's link names. */
  pluginId: string;
  store: Pick<Store, "waitingNotes" | "owedPointers" | "markPosted">;
  now(): number;
};

/** Whether the delivery judged the owed pointers to cap questions on the issues' views as they are now, so those still owed go out too. */
export type CapsJudged = boolean;

/** Whether a message of the user's is being answered: news waits for that turn to close. */
export type Answering = boolean;

export function createNews({ pluginId, store, now }: Deps) {
  /**
   * What waits to go out in the manager's chat, oldest first: its news, and a pointer to each
   * question its chat owes one, minted anew on each read and kept only as it is posted; to a cap
   * question only once `caps` judged it still waits.
   */
  function waiting({ coordinatorId }: Chat, caps: CapsJudged): News[] {
    const pointers = store
      .owedPointers(coordinatorId)
      .filter(({ cap }) => cap === null || caps)
      .map((asked) => pointerOf(pluginId, coordinatorId, asked, newNoteId()));
    return [...store.waitingNotes(coordinatorId), ...pointers].sort((a, b) => a.at - b.at);
  }

  /**
   * Posts each note waiting as a message of its own, oldest first, shown with `show`; the notes
   * posted. why each its own transaction: a message shown stays shown, so one that fails leaves only
   * itself and those after it waiting, for the next delivery.
   */
  function postAll(chat: Chat, caps: CapsJudged, show: (note: News) => void): News[] {
    const posted: News[] = [];
    for (const note of waiting(chat, caps)) {
      store.markPosted(note, now(), () => show(note));
      posted.push(note);
    }
    return posted;
  }

  return {
    /** Posts the chat's waiting news, each note a message of its own, unless a message of the user's is being answered; the notes posted. */
    send: (chat: Chat, answering: Answering, caps: CapsJudged, show: (note: News) => void): readonly News[] => (answering ? [] : postAll(chat, caps, show)),

    /** Posts all of the chat's waiting news, each note a message of its own, as the Chat switch goes off. */
    flush: (chat: Chat, caps: CapsJudged, show: (note: News) => void): readonly News[] => postAll(chat, caps, show),
  };
}
