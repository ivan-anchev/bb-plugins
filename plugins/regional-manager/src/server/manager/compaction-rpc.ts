// A regional manager's compaction threshold, as its Settings menu reads and sets it: the threshold
// beside its model's context window and how full that is, which bb measures once per turn and the
// plugin reads from bb each time. Nothing compacts here.
import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { Coordinator, coordinatorContract } from "../../contract.ts";
import { compactAtRefusal, compactAtTokens } from "../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Store } from "../store/store.ts";

type Usage = NonNullable<Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["context"]>>["usage"]>;

// The part of bb the threshold uses, as narrow as the code reads it: the manager thread's last measured use (null: none yet).
type CompactionBb = { sdk: { threads: { context(args: { threadId: string }): Promise<{ usage: Pick<Usage, "usedTokens" | "modelContextWindow"> | null }> } } };

type Deps = {
  bb: CompactionBb;
  store: Pick<Store, "coordinator" | "compactAt" | "setCompactAt">;
  /** The menu reads the threshold with compactionTag; a set makes it stale. */
  onChange(id: CoordinatorId): void;
};

type CompactionMethods = Pick<typeof coordinatorContract, "compaction" | "setCompactAt">;

export function compactionHandlers({ bb, store, onChange }: Deps): PluginRpcHandlers<CompactionMethods> {
  // why refuse an unknown id, or one not started: there is no thread to measure, and nothing to compact.
  function known(id: CoordinatorId): Coordinator {
    const coordinator = store.coordinator(id);
    if (coordinator === null) throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
    return coordinator;
  }

  return {
    compaction: async ({ coordinatorId }) => {
      const { usage } = await bb.sdk.threads.context({ threadId: known(coordinatorId).threadId });
      // why read after bb answers: a set made meanwhile is the one the menu must show.
      const compactAt = store.compactAt(coordinatorId);
      const modelContextWindow = usage === null ? null : usage.modelContextWindow;
      return { compactAt, modelContextWindow, compactAtTokens: compactAtTokens(compactAt, modelContextWindow), usedTokens: usage === null ? null : usage.usedTokens };
    },

    setCompactAt: ({ coordinatorId, compactAt }) => {
      known(coordinatorId);
      const refusal = compactAt === null ? null : compactAtRefusal(compactAt);
      if (refusal !== null) throw new Refusal({ code: "invalid", message: refusal });
      store.setCompactAt(coordinatorId, compactAt, Date.now());
      onChange(coordinatorId);
      return {};
    },
  };
}
