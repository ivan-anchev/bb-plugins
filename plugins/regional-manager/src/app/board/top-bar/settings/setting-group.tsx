// The entries of the Board's Settings menu: a setting group's name and its current value, which opens
// the submenu holding its choices, in bb's submenu idiom (a chevron at the row's end, the submenu
// beside the menu); or a setting's name that turns it on or off, checked while it is on. A new
// setting is one more of these in settings-menu.tsx.
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { CheckboxItem, ItemIndicator, Sub, SubContent, SubTrigger } from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";

type SettingGroupProps = {
  label: string;
  /** The value set, in the group's words: "Default (40%)", "55%". */
  value: string;
  /** The value set can't work as the user means it: it reads in the warning tone, after a warning glyph. */
  warn?: boolean;
  /** Escape in the submenu, before it closes it; preventing it keeps the submenu open (a field backing out of an edit). */
  onEscapeKeyDown?(event: KeyboardEvent): void;
  children: ReactNode;
};

export function SettingGroup({ label, value, warn = false, onEscapeKeyDown, children }: SettingGroupProps) {
  return (
    <Sub>
      <SubTrigger className="rmi-settings-item">
        <span className="rmi-settings-label">{label}</span>
        <span className="rmi-settings-value" data-warn={warn || undefined}>
          {warn && <Icon name="AlertTriangle" aria-hidden className="rmi-settings-glyph" />}
          {value}
        </span>
        <Icon name="ChevronRight" aria-hidden className="rmi-settings-chevron" />
      </SubTrigger>
      <SubContent className="rmi-settings-menu" aria-label={label} sideOffset={6} alignOffset={-5} collisionPadding={8} onEscapeKeyDown={onEscapeKeyDown}>
        {children}
      </SubContent>
    </Sub>
  );
}

/** A setting turned on or off by picking it, which closes the menu, as picking any entry does. */
export function SettingToggle({ label, on, disabled, onChange }: { label: string; on: boolean; disabled: boolean; onChange(on: boolean): void }) {
  return (
    <CheckboxItem className="rmi-settings-item" checked={on} disabled={disabled} onCheckedChange={onChange}>
      <span className="rmi-settings-label">{label}</span>
      <Check />
    </CheckboxItem>
  );
}

/** A chosen or checked row's check, in a slot every row keeps so the values line up. */
export function Check() {
  return (
    <span className="rmi-settings-check">
      <ItemIndicator>
        <Icon name="Check" aria-hidden />
      </ItemIndicator>
    </span>
  );
}
