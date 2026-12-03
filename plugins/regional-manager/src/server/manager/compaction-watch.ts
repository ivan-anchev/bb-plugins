// What the plugin's own compaction of a regional manager left: the context use the wake it
// compacted before ended its turn at, which the loop guard (compact-at.ts compactionDue) waits for
// use to grow away from. bb measures a turn as it runs and may measure it again after it ends
// (claude-code, about a second later), scoping each measurement to its turn, and keeps only a
// thread's latest. So the reading is taken from bb's events, of that turn only, as the manager
// goes idle and again on each event after while no later turn has started; a turn after it, the
// user's or a compaction the plugin didn't make, never moves it.
import { isDeepStrictEqual } from "node:util";
import type { PluginLogger } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { AfterCompaction } from "../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { ThreadRef } from "../agents/events/holder.ts";
import type { Store } from "../store/store.ts";

type TurnEventType = "turn/started" | "turn/completed" | "thread/contextWindowUsage/updated";

/** A bb event as the reading reads it: where it falls, the turn it belongs to, and its data, parsed here. */
type TurnEvent = { seq: number; scope: { kind: "thread" } | { kind: "turn"; turnId: string }; data: unknown };

/** The parts of bb the reading uses: a thread's events of one type after a sequence, oldest first, and its context use now. */
export type ReadingBb = {
  log: Pick<PluginLogger, "warn">;
  onDispose(hook: () => void): void;
  sdk: {
    threads: {
      events: { list(args: { threadId: string; types: [TurnEventType]; afterSeq: string; order: "asc"; limit: string }): Promise<readonly TurnEvent[]> };
      context(args: { threadId: string }): Promise<{ usage: { usedTokens: number } | null }>;
    };
  };
};

type ReadingStore = Pick<Store, "afterCompaction" | "measuredAfterCompaction">;

/** bb's measurement of a turn's context use; null tokens while it measures it again. */
const usageDataSchema = z.object({ contextWindowUsage: z.object({ usedTokens: z.number().nullable() }) });

/** bb counts every event of a thread in one sequence; a wake's turn holds far fewer measurements than this. */
const MEASUREMENTS_READ = "100";

export type CompactionReading = ReturnType<typeof compactionReading>;

/** Reads, then stores, what the plugin's last compaction of a manager left (see the file's head). */
export function compactionReading({ bb, store }: { bb: ReadingBb; store: ReadingStore }) {
  // why: a read can still be out when bb reloads or disables the plugin, and its answer must write nothing.
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
  });

  /** The wake's turn: its start, its id, whether it has ended, and whether a later turn has started. */
  async function wakeTurn(threadId: string, read: AfterCompaction) {
    // why the second after `afterTurnSeq`: the compaction runs as a turn of its own before the wake's.
    const [after, index] = read.kind === "awaiting" ? [read.afterTurnSeq, 1] : [read.turnSeq - 1, 0];
    const starts = await events(threadId, "turn/started", after, String(index + 2));
    const start = starts[index];
    if (start === undefined || start.scope.kind !== "turn") return null;
    const [end] = await events(threadId, "turn/completed", start.seq, "1");
    return { seq: start.seq, turnId: start.scope.turnId, ended: end !== undefined, later: starts[index + 1] !== undefined };
  }

  /** The latest measurement bb still holds of the turn; null when it holds none, as once a later turn's replaced it. */
  async function measurementOf(threadId: string, turn: { seq: number; turnId: string }): Promise<number | null> {
    const measured = (await events(threadId, "thread/contextWindowUsage/updated", turn.seq, MEASUREMENTS_READ))
      .filter(({ scope }) => scope.kind === "turn" && scope.turnId === turn.turnId)
      .map(({ data }) => usageDataSchema.safeParse(data))
      .flatMap((parsed) => (parsed.success && parsed.data.contextWindowUsage.usedTokens !== null ? [parsed.data.contextWindowUsage.usedTokens] : []));
    return measured.at(-1) ?? null;
  }

  const events = (threadId: string, type: TurnEventType, afterSeq: number, limit: string) => bb.sdk.threads.events.list({ threadId, types: [type], afterSeq: String(afterSeq), order: "asc", limit });

  /** What to store of the reading `read` now that the wake's turn has ended; null while it runs or nothing measured it yet. */
  async function nextReading(threadId: string, read: AfterCompaction): Promise<Extract<AfterCompaction, { kind: "measured" }> | null> {
    const turn = await wakeTurn(threadId, read);
    if (turn === null || !turn.ended) return null;
    const usedTokens = await endedAt(threadId, turn, read);
    return usedTokens === null ? null : { kind: "measured", turnSeq: turn.seq, turnId: turn.turnId, usedTokens, settled: turn.later };
  }

  /**
   * What the wake's turn ended at: bb's latest measurement of it, else what was stored of it. why
   * the use now when bb holds neither and a later turn has started: bb kept only the later turn's,
   * so the wake's is lost, and the larger use now only holds the next compaction back longer.
   */
  async function endedAt(threadId: string, turn: { seq: number; turnId: string; later: boolean }, read: AfterCompaction): Promise<number | null> {
    const measured = await measurementOf(threadId, turn);
    if (measured !== null) return measured;
    if (read.kind === "measured") return read.usedTokens;
    return turn.later ? usedNow(threadId) : null;
  }

  async function usedNow(threadId: string): Promise<number | null> {
    const { usage } = await bb.sdk.threads.context({ threadId });
    return usage === null ? null : usage.usedTokens;
  }

  return {
    /**
     * Reads the manager's thread for what the plugin's last compaction left and stores it, unless
     * it is settled or never was (null), or the stored reading changed meanwhile. Throws when bb
     * can't be read; the next event or wake reads again. A failed write is logged on its own.
     */
    async refresh(id: CoordinatorId, threadId: string): Promise<void> {
      const read = store.afterCompaction(id);
      if (read === null || (read.kind === "measured" && read.settled)) return;
      const next = await nextReading(threadId, read);
      if (next === null || disposed || isDeepStrictEqual(next, read)) return;
      try {
        store.measuredAfterCompaction(id, read, next);
      } catch (error) {
        bb.log.warn(`Could not store what the compaction of ${threadId} (${id}) left, ${next.usedTokens} tokens; its next event or wake reads it again: ${messageOf(error)}`);
      }
    },
  };
}

/** The parts of bb the watch uses beyond the reading's: the manager's thread going idle, and its events after. */
type WatchBb = {
  pluginId: string;
  log: Pick<PluginLogger, "warn">;
  events: {
    on(event: "thread.idle", handler: (payload: { thread: ThreadRef }) => Promise<void>): void;
    on(event: "experimental_thread.events", handler: (payload: { thread: ThreadRef & { status: string } }) => Promise<void>): void;
  };
};

type WatchDeps = { bb: WatchBb; store: Pick<Store, "roleOfThread">; reading: Pick<CompactionReading, "refresh"> };

/**
 * Refreshes the reading as a manager's thread goes idle, and on each of its events while it is
 * idle, as when bb measures the turn that just ended. why only idle: a turn still running can't
 * have been measured at its end yet.
 */
export function watchCompactedContext({ bb, store, reading }: WatchDeps): void {
  async function refresh(thread: ThreadRef): Promise<void> {
    // why skip before SQLite: most threads are another plugin's or the user's.
    if (thread.originPluginId !== bb.pluginId) return;
    const role = store.roleOfThread(thread.id);
    if (role?.kind !== "coordinator") return;
    try {
      await reading.refresh(role.coordinatorId, thread.id);
    } catch (error) {
      bb.log.warn(`Could not read what the compaction of ${thread.id} left; its next event reads again: ${messageOf(error)}`);
    }
  }

  bb.events.on("thread.idle", ({ thread }) => refresh(thread));
  bb.events.on("experimental_thread.events", async ({ thread }) => {
    if (thread.status === "idle") await refresh(thread);
  });
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
