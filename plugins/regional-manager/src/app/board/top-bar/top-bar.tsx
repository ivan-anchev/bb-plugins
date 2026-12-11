// The Board's top bar: the verification chip, then the Settings gear (settings/), at the bar's end
// as Activity Sidebar's filter sits at its row's end. A change either menu failed to save after it
// closed says why on its own line under the bar.
import type { CoordinatorId } from "../../../model/role.ts";
import { SettingsMenu } from "./settings/settings-menu.tsx";
import "./top-bar.css";
import { VerifyChip } from "./verify-chip/verify-chip.tsx";

export function TopBar({ coordinatorId, verify, showEmptyStatuses }: { coordinatorId: CoordinatorId; verify: boolean; showEmptyStatuses: boolean }) {
  return (
    <div className="rmi-top-bar">
      <VerifyChip coordinatorId={coordinatorId} verify={verify} />
      <SettingsMenu coordinatorId={coordinatorId} showEmptyStatuses={showEmptyStatuses} />
    </div>
  );
}
