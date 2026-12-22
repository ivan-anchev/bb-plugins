import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { CheckboxItem, ItemIndicator, Sub, SubContent, SubTrigger } from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";

type SettingGroupProps = {
  label: string;
  value: string;
  warn?: boolean;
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

export function SettingToggle({ label, on, disabled, onChange }: { label: string; on: boolean; disabled: boolean; onChange(on: boolean): void }) {
  return (
    <CheckboxItem className="rmi-settings-item" checked={on} disabled={disabled} onCheckedChange={onChange}>
      <span className="rmi-settings-label">{label}</span>
      <Check />
    </CheckboxItem>
  );
}

export function Check() {
  return (
    <span className="rmi-settings-check">
      <ItemIndicator>
        <Icon name="Check" aria-hidden />
      </ItemIndicator>
    </span>
  );
}
