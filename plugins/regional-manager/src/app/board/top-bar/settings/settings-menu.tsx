// The Board's Settings: a gear beside the verification chip opening a menu of its settings
// (setting-group.tsx), in Activity Sidebar's .as-menu: Compaction, an entry naming its current value
// that opens its own submenu, then Show empty statuses, checked while the Board shows a status with
// no issues. bb's host shims Radix, so the menu shares its overlay layer (focus, dismiss, Escape back
// to the gear).
import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { Content, Root, Trigger } from "@radix-ui/react-dropdown-menu";
import { useState } from "react";
import { coordinatorContract as contract } from "../../../../contract.ts";
import type { CompactAt } from "../../../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { SaveFailure } from "../save-failure.tsx";
import { CompactionGroup } from "./compaction-group.tsx";
import { SettingToggle } from "./setting-group.tsx";
import "./settings-menu.css";
import { useCompaction } from "./use-compaction.ts";

export function SettingsMenu({ coordinatorId }: { coordinatorId: CoordinatorId }) {
  const [open, setOpen] = useState(false);
  const compaction = useCompaction(coordinatorId);
  const emptyStatuses = useShowEmptyStatuses(coordinatorId);
  const failures = [compaction.failure, emptyStatuses.failure].filter((failure) => failure !== null);

  function openChange(next: boolean) {
    setOpen(next);
    if (next) compaction.readOnOpen();
  }
  function setCompactAt(compactAt: CompactAt | null, text: string) {
    compaction.set(compactAt, text);
    setOpen(false);
  }

  return (
    <>
      <Root open={open} onOpenChange={openChange}>
        <Trigger className="rmi-settings-gear" aria-label="Settings">
          <Gear />
        </Trigger>
        <Content className="rmi-settings-menu" aria-label="Settings" align="end" sideOffset={4} collisionPadding={8}>
          <CompactionGroup setting={compaction} onSet={setCompactAt} />
          <SettingToggle label="Show empty statuses" on={emptyStatuses.shown === true} disabled={emptyStatuses.shown === undefined} onChange={emptyStatuses.set} />
          {/* why `open` too: the menu stays mounted while it animates out, and the line under the bar takes over as it starts. */}
          {open &&
            failures.map((failure) => (
              <SaveFailure key={failure} place="menu">
                {failure}
              </SaveFailure>
            ))}
        </Content>
      </Root>
      {/* why under the bar too: a choice closes the menu, so a save that fails would otherwise go unsaid. */}
      {!open &&
        failures.map((failure) => (
          <SaveFailure key={failure} place="bar">
            {failure}
          </SaveFailure>
        ))}
    </>
  );
}

// ------------------------------------------------------------------ layer 2

/**
 * Whether the Board shows its empty statuses, from the settings it reads (undefined: not read), and
 * the save, with the failure until the next change. why predicted: the Board and this item change as
 * it is picked, not once the write and the read after it land; a failed write puts them back.
 */
function useShowEmptyStatuses(coordinatorId: CoordinatorId) {
  const read = experimental_useRpcQuery({ contract, method: "settings", input: { coordinatorId } });
  const save = experimental_useRpcMutation({
    contract,
    method: "setShowEmptyStatuses",
    optimistic: ({ coordinatorId: id, show }, cache) => cache.update("settings", { coordinatorId: id }, (current) => ({ ...current, showEmptyStatuses: show })),
  });
  const shown = read.data?.showEmptyStatuses;
  return {
    shown,
    // why the opposite of the value shown: a failed save is rolled back to the stored one, which it tried to change.
    failure: save.error === null ? null : `Couldn't ${shown === true ? "hide" : "show"} empty statuses: ${save.error.message}`,
    set(show: boolean) {
      // why nothing on failure: save.error says it, and the stored value never moved.
      save.mutate({ coordinatorId, show }).catch(() => {});
    },
  };
}

/** A gear, in the stroke of bb's icons. */
function Gear() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
