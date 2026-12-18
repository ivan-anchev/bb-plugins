// A regional manager's settings, as its Board's Settings menu reads and sets them: its compaction
// threshold beside its model's context window, which bb measures once per turn and the plugin reads
// from bb each time, and whether its Board shows a status with no issues. Nothing compacts here.
import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { Coordinator, coordinatorContract } from "../../contract.ts";
import { compactAtRefusal } from "../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Store } from "../store/store.ts";

type Usage = NonNullable<Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["context"]>>["usage"]>;

// The part of bb the settings use, as narrow as the code reads it: the manager thread's model window, as last measured (null: none yet).
type SettingsBb = { sdk: { threads: { context(args: { threadId: string }): Promise<{ usage: Pick<Usage, "modelContextWindow"> | null }> } } };

type Deps = {
  bb: SettingsBb;
  store: Pick<Store, "startOf" | "coordinator" | "compactAt" | "setCompactAt" | "showsEmptyStatuses" | "setShowEmptyStatuses">;
  /** The Board and its menu read the settings with settingsTag; a set makes them stale. */
  onChange(id: CoordinatorId): void;
};

type SettingsMethods = Pick<typeof coordinatorContract, "settings" | "setCompactAt" | "setShowEmptyStatuses">;

export function settingsHandlers({ bb, store, onChange }: Deps): PluginRpcHandlers<SettingsMethods> {
  // why refuse an unknown id, or one not started: there is no thread to measure, nothing to compact, and no Board.
  function known(id: CoordinatorId): void {
    if (store.startOf(id)?.kind !== "started") throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
  }

  /** The window of the thread the manager runs in, as bb last measured it; null before it is measured, or before a manager started in a chat has a work thread. */
  async function windowOf(id: CoordinatorId): Promise<number | null> {
    const coordinator = store.coordinator(id);
    if (coordinator === null) return null;
    const { usage } = await bb.sdk.threads.context({ threadId: coordinator.workThreadId });
    return usage === null ? null : usage.modelContextWindow;
  }

  return {
    settings: async ({ coordinatorId }) => {
      known(coordinatorId);
      const modelContextWindow = await windowOf(coordinatorId);
      // why read after bb answers: a set made meanwhile is the one the menu must show.
      return { compactAt: store.compactAt(coordinatorId), modelContextWindow, showEmptyStatuses: store.showsEmptyStatuses(coordinatorId) };
    },

    setCompactAt: ({ coordinatorId, compactAt }) => {
      known(coordinatorId);
      const refusal = compactAt === null ? null : compactAtRefusal(compactAt);
      if (refusal !== null) throw new Refusal({ code: "invalid", message: refusal });
      store.setCompactAt(coordinatorId, compactAt, Date.now());
      onChange(coordinatorId);
      return {};
    },

    setShowEmptyStatuses: ({ coordinatorId, show }) => {
      known(coordinatorId);
      store.setShowEmptyStatuses(coordinatorId, show);
      onChange(coordinatorId);
      return {};
    },
  };
}
