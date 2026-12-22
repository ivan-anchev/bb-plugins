import { BlobAvatar } from "blob-avatar";
import { EDGED_HUE, HUES, type Avatar } from "../../model/profile/avatar.ts";

const SIZES = { xs: 20, sm: 28, lg: 40 } as const;

const BODY_SCALE = 200 / 136;

const EDGE = ["0.5px 0", "-0.5px 0", "0 0.5px", "0 -0.5px"].map((offset) => `drop-shadow(${offset} 0 var(--input))`).join(" ");

export function AvatarBlob({ avatar, size }: { avatar: Avatar; size: keyof typeof SIZES }) {
  const box = Math.round(SIZES[size] * BODY_SCALE);
  return (
    <BlobAvatar
      aria-hidden
      shape={avatar.shape}
      color={HUES[avatar.hue]}
      expression={avatar.expression}
      animation="idle"
      paused
      size={box}
      className="pointer-events-none shrink-0"
      style={{ margin: (SIZES[size] - box) / 2, filter: avatar.hue === EDGED_HUE ? EDGE : undefined }}
    />
  );
}
