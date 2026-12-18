// chatNotes: what a manager's chat message names of its notes, read as the plugin's directive draws
// them: one note's Details row, or a batch's rows, one per subject. Answered only for a started manager's notes, and
// only with what the directive draws.
import type { PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { ChatNotes, coordinatorContract } from "../../../contract.ts";
import { rows } from "../../../model/chat/news/batch.ts";
import type { News, Note } from "../../../model/chat/note.ts";
import type { Store } from "../../store/store.ts";

/** The part of bb the read uses: where a thread's storage is. */
type NotesBb = { sdk: { threads: { storageLocation(args: { threadId: string }): Promise<{ hostId: string; storageRootPath: string }> } } };

export function notesHandlers(bb: NotesBb, store: Pick<Store, "notes" | "coordinator">): PluginRpcHandlers<Pick<typeof coordinatorContract, "chatNotes">> {
  return {
    chatNotes: async ({ ids }) => {
      const [first, ...rest] = store.notes(ids);
      const manager = first === undefined ? null : store.coordinator(first.coordinatorId);
      if (first === undefined || manager === null) return null;
      const { hostId, storageRootPath } = await bb.sdk.threads.storageLocation({ threadId: manager.workThreadId });
      return { coordinatorId: manager.id, work: { threadId: manager.workThreadId, projectId: manager.projectId, hostId, storageRootPath }, message: messageOf([first, ...rest.filter(({ coordinatorId }) => coordinatorId === manager.id)]) };
    },
  };
}

/** The message the notes make: a batch of the news among them, a row per subject, when there are two or more; else the first note. */
function messageOf([first, ...rest]: readonly [Note, ...Note[]]): ChatNotes["message"] {
  const [a, b, ...more] = [first, ...rest].filter(isNews);
  if (a === undefined || b === undefined) return { kind: "note", note: shown(first), news: first.urgency === "answer" ? null : { at: first.at, about: first.about } };
  const [lead, ...after] = rows([a, b, ...more]).map(({ latest, earlier }) => ({ about: latest.about, latest: update(latest), earlier: earlier.map(update) }));
  return { kind: "batch", rows: [lead, ...after] };
}

const shown = ({ id, visual, details }: Note) => ({ id, visual, details });
const update = (note: News) => ({ ...shown(note), summary: note.summary, at: note.at });
const isNews = (note: Note): note is News => note.urgency !== "answer";
