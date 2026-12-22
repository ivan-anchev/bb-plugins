import { z } from "zod";
import type { Avatar } from "../avatar.ts";
import { paintIn } from "./colour/paint.ts";
import { drawingOf } from "./drawing.ts";
import { ROSTER } from "./roster.ts";

export const pictureSizeSchema = z.number().int().min(16).max(96);
export const pictureSchema = z.object({ size: pictureSizeSchema, paths: z.array(z.object({ fill: z.string(), d: z.string() })) });
export type Picture = z.infer<typeof pictureSchema>;

export function pictureOf({ shape, hue }: Avatar, size: number): Picture {
  const paint = paintIn(hue);
  const layers = drawingOf(ROSTER[shape].plan, size).groups.flatMap((group) => group.layers);
  const paths = layers.flatMap(({ runs }) => runs).flatMap((run) => run.paths);
  return { size, paths: paths.map(({ fill, d }) => ({ fill: paint(fill), d })) };
}
