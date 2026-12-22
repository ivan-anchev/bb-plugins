import { z } from "zod";
import { avatarChoiceSchema, avatarSchema } from "./avatar.ts";

export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 500;

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(NAME_MAX),
  description: z.string().trim().min(1).max(DESCRIPTION_MAX).nullable(),
  avatar: avatarSchema,
});
export type Profile = z.infer<typeof profileSchema>;

export const newProfileSchema = profileSchema.extend({ avatar: avatarChoiceSchema });
export type NewProfile = z.infer<typeof newProfileSchema>;
