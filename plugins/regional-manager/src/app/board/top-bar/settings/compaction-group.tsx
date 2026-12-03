// The Settings menu's Compaction entry: when the regional manager's context is compacted, as its
// value, opening a submenu of presets (compaction-choices.ts), each beside the tokens it comes to,
// then Custom…, which turns into a field in its row: Enter sets what it holds, Escape backs out.
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { Item, ItemIndicator, Label, RadioGroup, RadioItem } from "@radix-ui/react-dropdown-menu";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import type { Compaction } from "../../../../contract.ts";
import type { CompactAt } from "../../../../model/compaction/compact-at.ts";
import { compactionChoices, parseCustom, type Choices } from "./compaction-choices.ts";
import { SettingGroup } from "./setting-group.tsx";
import type { CompactionSetting } from "./use-compaction.ts";

const CUSTOM = "custom";

/** `onSet` saves a choice and closes the menu, as picking any menu item does. */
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
  // why here: the submenu closes on Escape before the field sees it, so a field backing out of an edit stops it at the submenu.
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
            // why prevent: Custom turns into a field in place, with the menu still open.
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

// ------------------------------------------------------------------ layer 2

/** Saves the preset picked by its label; Custom, picked, turns into its field instead (its onSelect). */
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

/** Custom as a field in its row: Enter sets a percent or tokens, or says why it can't. */
function CustomField({ draft, onDraft, window, onSet }: CustomFieldProps) {
  const ids = useId();
  const [refusal, setRefusal] = useState<string | null>(null);

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    // why: the menu's typeahead and arrow keys would take focus from the field, and ArrowLeft would close the submenu.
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
          // why a ref callback: the field takes focus as Custom turns into it.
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

/** Why the threshold couldn't be read, and Retry, which reads it again. */
function ReadFailed({ message, onRetry }: { message: string; onRetry(): void }) {
  return (
    <>
      <p role="alert" className="rmi-settings-note" data-error>
        Couldn't read the threshold: {message}
      </p>
      <Item
        className="rmi-settings-item"
        // why prevent: Retry reads again with the submenu open, where the result shows.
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

/** The chosen row's check, in a slot every row keeps so the values line up. */
function Check() {
  return (
    <span className="rmi-settings-check">
      <ItemIndicator>
        <Icon name="Check" aria-hidden />
      </ItemIndicator>
    </span>
  );
}
