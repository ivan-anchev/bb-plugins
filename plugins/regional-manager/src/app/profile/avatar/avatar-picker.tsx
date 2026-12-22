import { useId, useMemo, useRef, type ReactNode } from "react";
import { EDGED_HUE, HUE_NAMES, HUES, randomStart, SHAPES, shuffledLook, type Avatar } from "../../../model/profile/avatar.ts";
import { Button } from "../../ui/button.tsx";
import { handFocusTo } from "../../ui/focus-hand-off.ts";
import { ReadFailure } from "../../ui/read-failure.tsx";
import { useTakenLooks } from "../use-manager.ts";
import { AVATAR_HOST } from "./avatar-host.ts";
import { ManagerAvatar } from "./manager-avatar.tsx";
import { ROSTER } from "../../../model/profile/roster/roster.ts";
import { useAvatarArt } from "./use-avatar-art.ts";

export function AvatarPicker({ value, onChange }: { value: Avatar; onChange(next: Avatar): void }) {
  const { looks, error, retry } = useTakenLooks();
  const shapeName = useShapeName();
  const shuffle = useRef<HTMLButtonElement>(null);
  const focusToShuffle = useMemo(() => handFocusTo(() => shuffle.current), []);
  return (
    <div className="flex flex-col items-start gap-3">
      <Button ref={shuffle} variant="secondary" size="touch" aria-disabled={looks === null} onClick={() => looks !== null && onChange(shuffledLook(randomStart(), looks, value))}>
        <ShuffleGlyph />
        Shuffle
      </Button>
      {error !== null && (
        <div ref={focusToShuffle}>
          <ReadFailure onRetry={retry}>Could not read the other regional managers' looks, so Shuffle waits: {error.message}</ReadFailure>
        </div>
      )}
      <Choices legend="Shape" options={SHAPES} nameOf={shapeName} columns={7} chosen={value.shape} onChoose={(shape) => onChange({ ...value, shape })}>
        {(shape) => <ManagerAvatar avatar={{ ...value, shape }} size="xs" />}
      </Choices>
      <Choices legend="Colour" options={HUE_NAMES} nameOf={capitalized} columns={6} chosen={value.hue} onChoose={(hue) => onChange({ ...value, hue })}>
        {(hue) => <span className={`size-4 rounded-full ${hue === EDGED_HUE ? "ring-1 ring-inset ring-input" : ""}`} style={{ backgroundColor: HUES[hue] }} />}
      </Choices>
    </div>
  );
}

type ChoicesProps<Option extends string> = { legend: string; options: readonly Option[]; nameOf(option: NoInfer<Option>): string; columns: number; chosen: Option; onChoose(option: Option): void; children(option: Option): ReactNode };

function Choices<Option extends string>({ legend, options, nameOf, columns, chosen, onChoose, children }: ChoicesProps<Option>) {
  const group = useId();
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5 self-stretch">
      <legend className="text-xs text-muted-foreground">{legend}</legend>
      <div className="-mx-1.5 grid" style={{ gridTemplateColumns: `repeat(auto-fill, ${CELL})`, maxWidth: `calc(${columns} * ${CELL})` }}>
        {options.map((option) => (
          <label {...AVATAR_HOST} key={option} className="group flex size-11 cursor-pointer items-center justify-center">
            <input type="radio" name={group} aria-label={nameOf(option)} checked={chosen === option} onChange={() => onChoose(option)} className="peer sr-only" />
            <span className="flex size-8 items-center justify-center rounded-md transition-colors duration-150 group-hover:bg-state-hover group-hover:duration-0 peer-checked:bg-secondary peer-checked:ring-1 peer-checked:ring-border peer-focus-visible:ring-1 peer-focus-visible:ring-ring">
              {children(option)}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const CELL = "2.75rem";

function useShapeName(): (shape: Avatar["shape"]) => string {
  return useAvatarArt() === "blob" ? capitalized : (shape) => ROSTER[shape].name;
}

const capitalized = (option: string): string => option.charAt(0).toUpperCase() + option.slice(1);

function ShuffleGlyph() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4">
      <path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
      <path d="m18 2 4 4-4 4M2 6h1.9c1.5 0 2.9.9 3.6 2.2M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
      <path d="m18 14 4 4-4 4" />
    </svg>
  );
}
