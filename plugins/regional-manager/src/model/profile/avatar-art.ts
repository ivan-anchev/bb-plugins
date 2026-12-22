import type { PluginSettingDescriptors } from "@get-bb/plugin-sdk";

export type AvatarArt = "roster" | "blob";

const BLOB_AVATARS = "blobAvatars";

export const AVATAR_SETTINGS = {
  [BLOB_AVATARS]: {
    type: "boolean",
    label: "Blob avatars",
    description: "Draw every regional manager as the blob it was before the robots. Each keeps its shape and colour either way, so turning this off brings the same robots back.",
    default: false,
  },
} as const satisfies PluginSettingDescriptors;

export const avatarArtOf = (settings: Readonly<Record<string, unknown>>): AvatarArt => (settings[BLOB_AVATARS] === true ? "blob" : "roster");
