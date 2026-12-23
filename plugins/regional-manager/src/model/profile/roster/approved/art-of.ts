import { createHash } from "node:crypto";
import type { StillPicture } from "../picture.ts";

export const SCHEMES = ["dark", "light"] as const;

export function artOf(paths: StillPicture["paths"], scheme: (typeof SCHEMES)[number]): string {
  const strokes = paths.flatMap(({ fill, d }) => {
    const shown = fill.replace(/light-dark\((\S+), (\S+)\)/, scheme === "light" ? "$1" : "$2");
    return d.split(/(?=M)/).map((outline) => `${shown}${outline}`);
  });
  return createHash("sha256").update(strokes.join("\n")).digest("hex").slice(0, 16);
}
