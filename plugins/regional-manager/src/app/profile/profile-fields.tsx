import { useId, type Ref } from "react";
import { DESCRIPTION_MAX, NAME_MAX } from "../../model/profile/profile.ts";
import { AVATAR_HOST } from "./avatar/avatar-host.ts";
import { ManagerAvatar } from "./avatar/manager-avatar.tsx";
import { AvatarPicker } from "./avatar/avatar-picker.tsx";
import { GrowingTextarea } from "../ui/growing-textarea.tsx";
import type { ProfileDraft } from "./profile-draft.ts";

const NAME_FIELD =
  "w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-1.5 text-base leading-6 text-foreground transition-colors duration-150 placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-invalid:border-destructive sm:text-sm sm:leading-5";

type ProfileFieldsProps = {
  value: ProfileDraft;
  onChange(next: ProfileDraft): void;
  nameError: string | null;
  nameRef?: Ref<HTMLInputElement>;
};

export function ProfileFields({ value, onChange, nameError, nameRef }: ProfileFieldsProps) {
  const ids = useId();
  return (
    <div className="flex flex-col gap-3">
      <div {...AVATAR_HOST} className="flex items-start gap-3">
        <ManagerAvatar avatar={value.avatar} size="lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <input
            ref={nameRef}
            type="text"
            aria-label="Name"
            placeholder="Name"
            autoComplete="off"
            maxLength={NAME_MAX}
            value={value.name}
            onChange={(event) => onChange({ ...value, name: event.target.value })}
            aria-invalid={nameError !== null}
            aria-describedby={nameError === null ? undefined : `${ids}-name-error`}
            className={NAME_FIELD}
          />
          {nameError !== null && (
            <p id={`${ids}-name-error`} role="alert" className="text-xs text-destructive-text">
              {nameError}
            </p>
          )}
          <GrowingTextarea
            aria-label="Description"
            placeholder="Description (optional)"
            maxLength={DESCRIPTION_MAX}
            value={value.description}
            onChange={(event) => onChange({ ...value, description: event.target.value })}
          />
        </div>
      </div>
      <AvatarPicker value={value.avatar} onChange={(avatar) => onChange({ ...value, avatar })} />
    </div>
  );
}
