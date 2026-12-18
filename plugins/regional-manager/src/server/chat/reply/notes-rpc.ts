// chatNotes: what a manager's chat message names of its notes, read as the plugin's directive draws
// them: one note's Details row, or a batch's rows. Answered only for a started manager's notes, and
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
      return { work: { threadId: manager.workThreadId, projectId: manager.projectId, hostId, storageRootPath }, message: messageOf([first, ...rest.filter(({ coordinatorId }) => coordinatorId === manager.id)]) };
    },
  };
}

/** The message the notes make: a batch of the news among them, in row order, when there are two or more; else the first note. */
function messageOf([first, ...rest]: readonly [Note, ...Note[]]): ChatNotes["message"] {
  const [a, b, ...more] = rows([first, ...rest].filter(isNews)).map((note) => ({ ...shown(note), summary: note.summary, at: note.at }));
  if (a === undefined || b === undefined) return { kind: "note", note: shown(first), at: first.urgency === "answer" ? null : first.at };
  return { kind: "batch", rows: [a, b, ...more] };
}

const shown = ({ id, visual, details }: Note) => ({ id, visual, details });
const isNews = (note: Note): note is News => note.urgency !== "answer";
