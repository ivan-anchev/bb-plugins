import type { Avatar } from "../../../model/profile/avatar.ts";
import { Blob } from "./blob.tsx";
import { RosterMark } from "./roster/roster-mark.tsx";
import { useAvatarArt } from "./use-avatar-art.ts";

const SIZES = { xs: 20, sm: 28, lg: 40 } as const;

type ManagerAvatarProps = { avatar: Avatar; size: keyof typeof SIZES };

export function ManagerAvatar({ avatar, size }: ManagerAvatarProps) {
  const art = useAvatarArt();
  const pixels = SIZES[size];
  switch (art) {
    case "roster":
      return <RosterMark shape={avatar.shape} hue={avatar.hue} size={pixels} />;
    case "blob":
      return <Blob avatar={avatar} size={pixels} />;
    case "reading":
      return <span aria-hidden className="block shrink-0" style={{ width: pixels, height: pixels }} />;
    default:
      return art satisfies never;
  }
}
