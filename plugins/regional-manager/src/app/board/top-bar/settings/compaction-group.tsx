import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { Item, Label, RadioGroup, RadioItem } from "@radix-ui/react-dropdown-menu";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import type { CompactAt } from "../../../../model/compaction/compact-at.ts";
import { compactionChoices, parseCustom, type Choices } from "./compaction-choices.ts";
import { Check, SettingGroup } from "./setting-group.tsx";
import type { CompactionSetting } from "./use-compaction.ts";

const CUSTOM = "custom";

export function CompactionGroup({ setting, onSet }: { setting: CompactionSetting; onSet(compactAt: CompactAt | null, text: string): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const customRef = useRef<HTMLDivElement>(null);
  const { shown } = setting;

  if (shown === undefined) {
    return (
      <SettingGroup label="Compaction" value={setting.readError === null ? "…" : ""}>
        {setting.readError === null ? <p className="rmi-settings-note">Reading the threshold…</p> : <ReadFailed message={setting.readError.message} onRetry={setting.retry} />}
      </SettingGroup>
    );
  }

  const choices = compactionChoices(shown.compactAt, shown.modelContextWindow);
  function backOut(event: globalThis.KeyboardEvent) {
    if (draft === null) return;
    event.preventDefault();
    flushSync(() => setDraft(null));
    customRef.current?.focus();
  }

  return (
    <SettingGroup label="Compaction" value={choices.value} warn={choices.pastWindow !== null} onEscapeKeyDown={backOut}>
      <Label className="rmi-settings-title">
        <span>Compact context at</span>
        {shown.modelContextWindow === null && <span>window unknown</span>}
      </Label>
      <RadioGroup value={choices.chosen === null ? CUSTOM : choices.chosen.label} onValueChange={(label) => pick(choices, label, onSet)}>
        {choices.presets.map((preset) => (
          <RadioItem key={preset.label} value={preset.label} className="rmi-settings-item" disabled={setting.pending}>
            <span className="rmi-settings-label">{preset.label}</span>
            <span className="rmi-settings-value">{preset.aside}</span>
            <Check />
          </RadioItem>
        ))}
        {draft === null ? (
          <RadioItem
            ref={customRef}
            value={CUSTOM}
            className="rmi-settings-item"
            disabled={setting.pending}
            onSelect={(event) => {
              event.preventDefault();
              setDraft(choices.custom === null ? "" : choices.custom.draft);
            }}
          >
            <span className="rmi-settings-label">{choices.custom === null ? "Custom…" : choices.custom.label}</span>
            <span className="rmi-settings-value" data-warn={(choices.custom !== null && choices.pastWindow !== null) || undefined}>
              {choices.custom?.aside}
            </span>
            <Check />
          </RadioItem>
        ) : (
          <CustomField draft={draft} onDraft={setDraft} window={shown.modelContextWindow} onSet={onSet} />
        )}
      </RadioGroup>
      {choices.pastWindow !== null && (
        <p className="rmi-settings-note" data-warn>
          <Icon name="AlertTriangle" aria-hidden className="rmi-settings-glyph" />
          <span>{choices.pastWindow}</span>
        </p>
      )}
    </SettingGroup>
  );
}

function pick(choices: Choices, label: string, onSet: (compactAt: CompactAt | null, text: string) => void) {
  const preset = choices.presets.find((row) => row.label === label);
  if (preset !== undefined) onSet(preset.compactAt, preset.label);
}

type CustomFieldProps = {
  draft: string;
  onDraft(draft: string): void;
  window: number | null;
  onSet(compactAt: CompactAt | null, text: string): void;
};

function CustomField({ draft, onDraft, window, onSet }: CustomFieldProps) {
  const ids = useId();
  const [refusal, setRefusal] = useState<string | null>(null);

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    event.stopPropagation();
    if (event.key !== "Enter") return;
    event.preventDefault();
    const typed = parseCustom(draft, window);
    if ("refusal" in typed) setRefusal(typed.refusal);
    else onSet(typed.compactAt, draft.trim());
  }

  return (
    <>
      <div className="rmi-settings-item" data-field>
        <label htmlFor={`${ids}-field`} className="rmi-settings-label">
          Custom
        </label>
        <input
          id={`${ids}-field`}
          ref={(field) => field?.focus()}
          className="rmi-settings-field"
          type="text"
          inputMode={window === null ? "text" : "decimal"}
          autoComplete="off"
          spellCheck={false}
          placeholder={window === null ? "450k" : "55%"}
          aria-label={window === null ? "Custom threshold, in tokens" : "Custom threshold, a percent of the window or tokens"}
          aria-invalid={refusal !== null || undefined}
          aria-describedby={refusal === null ? undefined : `${ids}-refusal`}
          value={draft}
          onChange={(event) => {
            onDraft(event.target.value);
            setRefusal(null);
          }}
          onKeyDown={keyDown}
        />
        <span className="rmi-settings-check" />
      </div>
      {refusal !== null && (
        <p id={`${ids}-refusal`} role="alert" className="rmi-settings-note" data-warn>
          {refusal}
        </p>
      )}
    </>
  );
}

function ReadFailed({ message, onRetry }: { message: string; onRetry(): void }) {
  return (
    <>
      <p role="alert" className="rmi-settings-note" data-error>
        Couldn't read the threshold: {message}
      </p>
      <Item
        className="rmi-settings-item"
        onSelect={(event) => {
          event.preventDefault();
          onRetry();
        }}
      >
        <span className="rmi-settings-label">Retry</span>
      </Item>
    </>
  );
}
