import { isDeepStrictEqual } from "node:util";
import type { PluginLogger } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { messageOf } from "../../error-text.ts";
import type { AfterCompaction } from "../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { ThreadRef } from "../agents/events/holder.ts";
import type { Store } from "../store/store.ts";

type TurnEventType = "turn/started" | "turn/completed" | "thread/contextWindowUsage/updated";

type TurnEvent = { seq: number; scope: { kind: "thread" } | { kind: "turn"; turnId: string }; data: unknown };

type ReadingBb = {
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

const usageDataSchema = z.object({ contextWindowUsage: z.object({ usedTokens: z.number().nullable() }) });

const MEASUREMENTS_READ = "100";

export type CompactionReading = ReturnType<typeof compactionReading>;

export function compactionReading({ bb, store }: { bb: ReadingBb; store: ReadingStore }) {
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
  });

  async function wakeTurn(threadId: string, read: AfterCompaction) {
    const [after, index] = read.kind === "awaiting" ? [read.afterTurnSeq, 1] : [read.turnSeq - 1, 0];
    const starts = await events(threadId, "turn/started", after, String(index + 2));
    const start = starts[index];
    if (start === undefined || start.scope.kind !== "turn") return null;
    const [end] = await events(threadId, "turn/completed", start.seq, "1");
    return { seq: start.seq, turnId: start.scope.turnId, ended: end !== undefined, later: starts[index + 1] !== undefined };
  }

  async function measurementOf(threadId: string, turn: { seq: number; turnId: string }): Promise<number | null> {
    const measured = (await events(threadId, "thread/contextWindowUsage/updated", turn.seq, MEASUREMENTS_READ))
      .filter(({ scope }) => scope.kind === "turn" && scope.turnId === turn.turnId)
      .map(({ data }) => usageDataSchema.safeParse(data))
      .flatMap((parsed) => (parsed.success && parsed.data.contextWindowUsage.usedTokens !== null ? [parsed.data.contextWindowUsage.usedTokens] : []));
    return measured.at(-1) ?? null;
  }

  const events = (threadId: string, type: TurnEventType, afterSeq: number, limit: string) => bb.sdk.threads.events.list({ threadId, types: [type], afterSeq: String(afterSeq), order: "asc", limit });

  async function nextReading(threadId: string, read: AfterCompaction): Promise<Extract<AfterCompaction, { kind: "measured" }> | null> {
    const turn = await wakeTurn(threadId, read);
    if (turn === null || !turn.ended) return null;
    const usedTokens = await endedAt(threadId, turn, read);
    return usedTokens === null ? null : { kind: "measured", turnSeq: turn.seq, turnId: turn.turnId, usedTokens, settled: turn.later };
  }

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

type WatchBb = {
  pluginId: string;
  log: Pick<PluginLogger, "warn">;
  events: {
    on(event: "thread.idle", handler: (payload: { thread: ThreadRef }) => Promise<void>): void;
    on(event: "experimental_thread.events", handler: (payload: { thread: ThreadRef & { status: string } }) => Promise<void>): void;
  };
};

type WatchDeps = { bb: WatchBb; store: Pick<Store, "roleOfThread">; reading: Pick<CompactionReading, "refresh"> };

export function watchCompactedContext({ bb, store, reading }: WatchDeps): void {
  async function refresh(thread: ThreadRef): Promise<void> {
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
