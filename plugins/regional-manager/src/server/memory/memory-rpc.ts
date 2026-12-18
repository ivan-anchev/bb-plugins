// The board's Memory reads and writes: the same files and the same compare-and-swap as the
// Coordinator's tools, for a started regional manager. A save wakes the thread.
import type { PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract } from "../../contract.ts";
import { previewOf } from "../../model/memory-file.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Inbox } from "../inbox/inbox.ts";
import type { Store } from "../store/store.ts";
import type { MemoryRoot } from "./memory-files.ts";

type MemoryMethods = Pick<typeof coordinatorContract, "memoryList" | "memoryRead" | "memoryWrite">;

export function memoryHandlers(store: Pick<Store, "startOf">, memory: MemoryRoot, inbox: Pick<Inbox, "record">): PluginRpcHandlers<MemoryMethods> {
  // why refuse an unknown id, or one not started: its memory would read as an empty folder, and a write would make one.
  // why started, not running: a manager started in a chat has its memory before its first message starts its work thread.
  function of(id: CoordinatorId) {
    if (store.startOf(id)?.kind !== "started") throw new Error(`There is no started regional manager ${id}.`);
    return memory.of(id);
  }

  return {
    // why each read whole: the list previews each file's start, and the folder holds a few small files.
    memoryList: ({ coordinatorId }) => {
      const files = of(coordinatorId);
      return {
        files: files.list().flatMap((file) => {
          const text = files.read(file).text;
          const modifiedAt = files.modifiedAt(file);
          // why skipped: a file deleted since the folder was listed.
          return text === null || modifiedAt === null ? [] : [{ file, preview: previewOf(text.content), modifiedAt }];
        }),
      };
    },
    memoryRead: ({ coordinatorId, file }) => of(coordinatorId).read(file),
    memoryWrite: ({ coordinatorId, file, content, baseVersion }) => {
      const outcome = of(coordinatorId).write(file, content, baseVersion);
      if (outcome.outcome === "saved") inbox.record(coordinatorId, { kind: "memory-edited", file });
      return outcome;
    },
  };
}
