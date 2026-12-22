import type { PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../../error-text.ts";
import type { IssueView } from "../../../model/issue/status.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { Inbox } from "../../inbox/inbox.ts";
import { settlesWithin } from "../../settles-within.ts";
import type { Store } from "../../store/store.ts";
import type { CurrentViews } from "./current-views.ts";

const TICK_WAIT_MS = 20_000;

type Deps = {
  bb: { log: Pick<PluginLogger, "warn">; onDispose(hook: () => void): void };
  store: Pick<Store, "coordinators" | "observeStatuses">;
  views: Pick<CurrentViews, "whileCurrent">;
  inbox: Pick<Inbox, "unblocked">;
  publish(id: CoordinatorId): void;
  observed(id: CoordinatorId, views: readonly IssueView[]): void;
  now(): number;
};

export type ViewWatch = ReturnType<typeof watchViews>;

export function watchViews({ bb, store, views, inbox, publish, observed, now }: Deps, tickWaitMs = TICK_WAIT_MS) {
  const running = new Map<CoordinatorId, Promise<boolean>>();
  const told = new Map<CoordinatorId, number>();
  const covers = new Map<CoordinatorId, number>();
  const outwaited = new WeakSet<Promise<boolean>>();
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
  });

  const toldOf = (id: CoordinatorId): number => told.get(id) ?? 0;
  const coversOf = (id: CoordinatorId): number => covers.get(id) ?? 0;

  function observe(id: CoordinatorId, current: readonly IssueView[]): number {
    inbox.unblocked(id, current);
    observed(id, current);
    return store.observeStatuses(id, current, now());
  }

  async function settle(id: CoordinatorId): Promise<boolean> {
    try {
      for (;;) {
        if (disposed) return false;
        let covered = 0;
        const observed = await views.whileCurrent(id, (current) => {
          covered = toldOf(id);
          return observe(id, current);
        });
        if (observed === null) return false;
        covers.set(id, covered);
        if (observed.acted > 0) publish(id);
        if (toldOf(id) === covered) return true;
      }
    } catch (error: unknown) {
      bb.log.warn(`Could not read what ${id}'s issues say now; the next change or tick tries again: ${messageOf(error)}`);
      return false;
    } finally {
      running.delete(id);
    }
  }

  function settled(id: CoordinatorId): Promise<boolean> {
    const current = running.get(id);
    if (current !== undefined) return current;
    const run = Promise.resolve().then(() => settle(id));
    running.set(id, run);
    return run;
  }

  return {
    changed(id: CoordinatorId): void {
      told.set(id, toldOf(id) + 1);
      void settled(id);
    },

    async current(id: CoordinatorId): Promise<void> {
      if (!running.has(id) && coversOf(id) === toldOf(id)) return;
      if (!(await settled(id))) throw new Error(`Could not read what ${id}'s issues say now; the next change or tick tries again.`);
    },

    async tick(): Promise<void> {
      const reads = store
        .coordinators()
        .map(({ id }) => settled(id))
        .filter((read) => !outwaited.has(read));
      if (await settlesWithin(Promise.all(reads), tickWaitMs)) return;
      for (const read of reads) outwaited.add(read);
    },
  };
}
