// The Board's Settings: a gear beside the verification chip opening a menu of setting groups, each an
// entry naming its current value that opens its own submenu (setting-group.tsx), in Activity
// Sidebar's .as-menu. Compaction is the only group yet; another is one more entry in the menu. bb's
// host shims Radix, so the menu shares its overlay layer (focus, dismiss, Escape back to the gear).
import { Content, Root, Trigger } from "@radix-ui/react-dropdown-menu";
import { useState } from "react";
import type { CompactAt } from "../../../../model/compaction/compact-at.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { SaveFailure } from "../save-failure.tsx";
import { CompactionGroup } from "./compaction-group.tsx";
import "./settings-menu.css";
import { useCompaction } from "./use-compaction.ts";

export function SettingsMenu({ coordinatorId }: { coordinatorId: CoordinatorId }) {
  const [open, setOpen] = useState(false);
  const compaction = useCompaction(coordinatorId);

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
          {/* why `open` too: the menu stays mounted while it animates out, and the line under the bar takes over as it starts. */}
          {compaction.failure !== null && open && <SaveFailure place="menu">{compaction.failure}</SaveFailure>}
        </Content>
      </Root>
      {/* why under the bar too: a choice closes the menu, so a save that fails would otherwise go unsaid. */}
      {compaction.failure !== null && !open && <SaveFailure place="bar">{compaction.failure}</SaveFailure>}
    </>
  );
}

// ------------------------------------------------------------------ layer 2

/** A gear, in the stroke of bb's icons. */
function Gear() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
