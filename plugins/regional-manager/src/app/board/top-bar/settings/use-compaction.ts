import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { coordinatorContract as contract, type Settings } from "../../../../contract.ts";
import type { CompactAt } from "../../../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { sameCompactAt } from "./compaction-choices.ts";

export type CompactionSetting = ReturnType<typeof useCompaction>;

export function useCompaction(coordinatorId: CoordinatorId) {
  const read = experimental_useRpcQuery({ contract, method: "settings", input: { coordinatorId } });
  const save = experimental_useRpcMutation({ contract, method: "setCompactAt" });
  const [asked, setAsked] = useState<{ compactAt: CompactAt | null } | null>(null);
  const [askedText, setAskedText] = useState("");
  const stored = read.data;
  if (asked !== null && stored !== undefined && sameCompactAt(asked.compactAt, stored.compactAt)) setAsked(null);

  return {
    shown: stored === undefined ? undefined : ({ compactAt: asked === null ? stored.compactAt : asked.compactAt, modelContextWindow: stored.modelContextWindow } satisfies Pick<Settings, "compactAt" | "modelContextWindow">),
    readError: read.error,
    pending: save.isPending,
    failure: save.error === null ? null : `Couldn't set compaction to ${askedText}: ${save.error.message}`,
    readOnOpen() {
      void read.refetch();
    },
    retry() {
      void read.refetch();
    },
    set(compactAt: CompactAt | null, text: string) {
      setAsked({ compactAt });
      setAskedText(text);
      save.mutate({ coordinatorId, compactAt }).catch(() => setAsked(null));
    },
  };
}
