import { newNoteId, type News } from "../../../model/chat/note.ts";
import { pointerOf } from "../../../model/chat/news/pointer.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Store } from "../../store/store.ts";

type Deps = {
  pluginId: string;
  store: Pick<Store, "waitingNotes" | "owedPointers" | "markPosted">;
  now(): number;
};

export type CapsJudged = boolean;

export type Answering = boolean;

export function createNews({ pluginId, store, now }: Deps) {
  function waiting({ coordinatorId }: Chat, caps: CapsJudged): News[] {
    const pointers = store
      .owedPointers(coordinatorId)
      .filter(({ cap }) => cap === null || caps)
      .map((asked) => pointerOf(pluginId, coordinatorId, asked, newNoteId()));
    return [...store.waitingNotes(coordinatorId), ...pointers].sort((a, b) => a.at - b.at);
  }

  function postAll(chat: Chat, caps: CapsJudged, show: (note: News) => void): News[] {
    const posted: News[] = [];
    for (const note of waiting(chat, caps)) {
      store.markPosted(note, now(), () => show(note));
      posted.push(note);
    }
    return posted;
  }

  return {
    send: (chat: Chat, answering: Answering, caps: CapsJudged, show: (note: News) => void): readonly News[] => (answering ? [] : postAll(chat, caps, show)),

    flush: (chat: Chat, caps: CapsJudged, show: (note: News) => void): readonly News[] => postAll(chat, caps, show),
  };
}
