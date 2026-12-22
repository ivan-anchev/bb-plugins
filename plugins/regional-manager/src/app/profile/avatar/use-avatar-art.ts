import { useSettings } from "@get-bb/plugin-sdk/app";
import { avatarArtOf, type AvatarArt } from "../../../model/profile/avatar-art.ts";

export function useAvatarArt(): AvatarArt | "reading" {
  const { values = {}, isLoading } = useSettings();
  return isLoading ? "reading" : avatarArtOf(values);
}
