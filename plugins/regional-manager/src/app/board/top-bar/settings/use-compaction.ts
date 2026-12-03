// One regional manager's compaction threshold as its Settings menu holds it: read each time the menu
// opens, and set from the Compaction submenu, showing what was asked while it saves and the stored
// value once the read gives it back or the save fails, with the failure until the next change.
import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { coordinatorContract as contract, type Compaction } from "../../../../contract.ts";
import type { CompactAt } from "../../../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { sameCompactAt } from "./compaction-choices.ts";

export type CompactionSetting = ReturnType<typeof useCompaction>;

export function useCompaction(coordinatorId: CoordinatorId) {
  const [opened, setOpened] = useState(false);
  const read = experimental_useRpcQuery({ contract, method: "compaction", input: { coordinatorId }, enabled: opened });
  const save = experimental_useRpcMutation({ contract, method: "setCompactAt" });
  const [asked, setAsked] = useState<{ compactAt: CompactAt | null } | null>(null);
  const [askedText, setAskedText] = useState("");
  const stored = read.data;
  // why during render: once the read gives back what was asked, the stored value takes over.
  if (asked !== null && stored !== undefined && sameCompactAt(asked.compactAt, stored.compactAt)) setAsked(null);

  return {
    /** The threshold to show (what was asked, while it saves) and the window, once read. */
    shown: stored === undefined ? undefined : ({ compactAt: asked === null ? stored.compactAt : asked.compactAt, modelContextWindow: stored.modelContextWindow } satisfies Compaction),
    readError: read.error,
    pending: save.isPending,
    failure: save.error === null ? null : `Couldn't set compaction to ${askedText}: ${save.error.message}`,
    /** Reads the threshold: the first time the menu opens, and again on every later opening, a failed read's included. why again: the window is bb's, and changes with the manager's model. */
    readOnOpen() {
      if (opened) void read.refetch();
      else setOpened(true);
    },
    retry() {
      void read.refetch();
    },
    /** Saves `compactAt`, which the menu calls `text` ("55%", "Default (40%)"). */
    set(compactAt: CompactAt | null, text: string) {
      setAsked({ compactAt });
      setAskedText(text);
      save.mutate({ coordinatorId, compactAt }).catch(() => setAsked(null));
    },
  };
}
