import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract } from "../../contract.ts";
import { compactAtRefusal } from "../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Store } from "../store/store.ts";

type Usage = NonNullable<Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["context"]>>["usage"]>;

type SettingsBb = { sdk: { threads: { context(args: { threadId: string }): Promise<{ usage: Pick<Usage, "modelContextWindow"> | null }> } } };

type Deps = {
  bb: SettingsBb;
  store: Pick<Store, "startOf" | "coordinator" | "compactAt" | "setCompactAt" | "showsEmptyStatuses" | "setShowEmptyStatuses">;
  onChange(id: CoordinatorId): void;
};

type SettingsMethods = Pick<typeof coordinatorContract, "settings" | "setCompactAt" | "setShowEmptyStatuses">;

export function settingsHandlers({ bb, store, onChange }: Deps): PluginRpcHandlers<SettingsMethods> {
  function known(id: CoordinatorId): void {
    if (store.startOf(id)?.kind !== "started") throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
  }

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
