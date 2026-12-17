// chatNotes: what a manager's chat message names of its notes, read when the user opens its Details
// row. Answered only for a started manager's notes, and only with what the row draws.
import type { PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract } from "../../../contract.ts";
import type { Store } from "../../store/store.ts";

/** The part of bb the read uses: where a thread's storage is. */
type NotesBb = { sdk: { threads: { storageLocation(args: { threadId: string }): Promise<{ hostId: string; storageRootPath: string }> } } };

export function notesHandlers(bb: NotesBb, store: Pick<Store, "notes" | "coordinator">): PluginRpcHandlers<Pick<typeof coordinatorContract, "chatNotes">> {
  return {
    chatNotes: async ({ ids }) => {
      const notes = store.notes(ids);
      const manager = notes[0] === undefined ? null : store.coordinator(notes[0].coordinatorId);
      if (manager === null) return null;
      const { hostId, storageRootPath } = await bb.sdk.threads.storageLocation({ threadId: manager.workThreadId });
      return {
        work: { threadId: manager.workThreadId, projectId: manager.projectId, hostId, storageRootPath },
        notes: notes.filter(({ coordinatorId }) => coordinatorId === manager.id).map(({ id, visual, details }) => ({ id, visual, details })),
      };
    },
  };
}
