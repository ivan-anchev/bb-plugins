import { z } from "zod";
import { avatarSchema, freeLook, type Avatar } from "../../model/profile/avatar.ts";
import { profileSchema, type Profile } from "../../model/profile/profile.ts";
import type { CoordinatorId } from "../../model/role.ts";

const profileDraftSchema = z.object({ name: z.string(), description: z.string(), avatar: avatarSchema });
export type ProfileDraft = z.infer<typeof profileDraftSchema>;

export const storedDraftSchema = profileDraftSchema.extend({ avatar: avatarSchema.nullable().catch(null) });
export type StoredDraft = z.infer<typeof storedDraftSchema>;

export const withLook = (draft: StoredDraft, look: Avatar): ProfileDraft => ({ ...draft, avatar: draft.avatar ?? look });

export const newDraft = (start: number, taken: readonly Avatar[]): ProfileDraft => ({ name: "", description: "", avatar: freeLook(start, taken) });


export const NEW_PROFILE_KEY = "coordinator-new-profile";

export const profileEditKeyOf = (coordinatorId: CoordinatorId): string => `coordinator-profile-edit:${coordinatorId}`;

export const draftOf = ({ name, description, avatar }: Profile): ProfileDraft => ({ name, description: description ?? "", avatar });

export function profileOf({ name, description, avatar }: ProfileDraft): Profile | null {
  const parsed = profileSchema.safeParse({ name, description: description.trim() === "" ? null : description, avatar });
  return parsed.success ? parsed.data : null;
}

export const NAME_MISSING = "Give it a name.";
