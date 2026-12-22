import type { CoordinatorId } from "../../../model/role.ts";
import { SettingsMenu } from "./settings/settings-menu.tsx";
import "./top-bar.css";
import { VerifyChip } from "./verify-chip/verify-chip.tsx";

export function TopBar({ coordinatorId, verify }: { coordinatorId: CoordinatorId; verify: boolean }) {
  return (
    <div className="rmi-top-bar">
      <VerifyChip coordinatorId={coordinatorId} verify={verify} />
      <SettingsMenu coordinatorId={coordinatorId} />
    </div>
  );
}
