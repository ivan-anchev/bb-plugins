import { avatarSchema, SHAPES, type Avatar } from "../../model/profile/avatar.ts";
import { ROSTER } from "../../model/profile/roster/roster.ts";

export function lookLabelled([mark, colour]: readonly (string | null)[]): Avatar {
  return avatarSchema.parse({ kind: "blob", shape: SHAPES.find((shape) => ROSTER[shape].name === mark), hue: colour?.toLowerCase(), expression: "neutral" });
}
