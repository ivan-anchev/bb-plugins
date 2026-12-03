// Why a setting's change didn't save, said by the top bar's menus (verify-chip/, settings/): in the
// menu while it is open, and on its own line under the bar once it closed.
import type { ReactNode } from "react";

export function SaveFailure({ place, children }: { place: "menu" | "bar"; children: ReactNode }) {
  return (
    <p role="alert" className="rmi-save-failure" data-place={place}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="rmi-save-failure-glyph">
        <circle cx="12" cy="12" r="10" />
        <path d="M12 8v4M12 16h.01" />
      </svg>
      <span>{children}</span>
    </p>
  );
}
