// What a regional manager's context holds after the plugin compacted it, read as each of its turns
// ends. The loop guard (compact-at.ts compactionDue) waits for use to grow away from the lowest
// reading since that compaction; a wake reads it too, but a turn the user starts between two wakes
// would grow it unseen, so the reading the compacted wake's own turn left would be lost.
import type { PluginLogger } from "@get-bb/plugin-sdk";
import type { Store } from "../store/store.ts";

/** A thread as bb's thread.idle names it, down to the fields the watch reads. */
type ThreadRef = { id: string; originPluginId: string | null };

/** The parts of bb the watch uses. */
type CompactionWatchBb = {
  pluginId: string;
  log: Pick<PluginLogger, "warn">;
  onDispose(hook: () => void): void;
  events: { on(event: "thread.idle", handler: (payload: { thread: ThreadRef }) => Promise<void>): void };
  sdk: { threads: { context(args: { threadId: string }): Promise<{ usage: { usedTokens: number } | null }> } };
};

type Deps = { bb: CompactionWatchBb; store: Pick<Store, "roleOfThread" | "afterCompaction" | "measuredContext"> };

/**
 * As a turn of a manager the plugin has compacted ends, lowers the use measured since (see
 * measuredContext) to what bb measured. why on every turn's end: the compaction's own turn may
 * measure nothing new, and only a later turn shows what it left. why no ordering of reads: the
 * lowest wins whichever lands last.
 */
export function watchCompactedContext({ bb, store }: Deps): void {
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
  });

  bb.events.on("thread.idle", async ({ thread }) => {
    // why skip before SQLite: most threads are another plugin's or the user's.
    if (thread.originPluginId !== bb.pluginId) return;
    const role = store.roleOfThread(thread.id);
    if (role?.kind !== "coordinator" || store.afterCompaction(role.coordinatorId) === null) return;
    try {
      const { usage } = await bb.sdk.threads.context({ threadId: thread.id });
      if (!disposed && usage !== null) store.measuredContext(role.coordinatorId, usage.usedTokens);
    } catch (error) {
      bb.log.warn(`Could not read the context of ${thread.id} as its turn ended; the next turn's end or wake reads it again: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
