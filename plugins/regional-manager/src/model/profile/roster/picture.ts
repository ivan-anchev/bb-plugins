import { z } from "zod";
import type { Avatar } from "../avatar.ts";
import { paintIn, type Paint } from "./colour/paint.ts";
import { drawingOf, type Group, type Layer, type Run } from "./drawing.ts";
import { lifted, plain } from "./iso/fill.ts";
import type { Target } from "./motion/gesture.ts";
import { largestFirst, playableSchema } from "./motion/playable.ts";
import { ROSTER } from "./roster.ts";

const pathSchema = z.object({ fill: z.string(), d: z.string() });
const outlinedPathSchema = pathSchema.extend({ outline: z.number().optional() });
const partSchema = z.object({
  part: z.string(),
  opacity: z.number(),
  get paths(): z.ZodArray<z.ZodUnion<[typeof partSchema, typeof outlinedPathSchema]>> {
    return z.array(z.union([partSchema, outlinedPathSchema]));
  },
});
type Part = z.infer<typeof partSchema>;
export type Piece = Part["paths"][number];

export const pictureSizeSchema = z.number().int().min(16).max(96);
const stillPictureSchema = z.object({ size: pictureSizeSchema, paths: z.array(pathSchema) });
const movingPictureSchema = z.object({ size: pictureSizeSchema, paths: partSchema.shape.paths, gestures: z.array(playableSchema) });
export const pictureSchema = z.union([movingPictureSchema, stillPictureSchema]);
export type StillPicture = z.infer<typeof stillPictureSchema>;
type MovingPicture = z.infer<typeof movingPictureSchema>;

export function movingPictureOf({ shape, hue }: Pick<Avatar, "shape" | "hue">, size: number): MovingPicture {
  const { plan, gesture } = ROSTER[shape];
  const { groups, fit } = drawingOf(plan, size);
  const paint = paintIn(hue);
  return { size, paths: [part("whole", groups.flatMap((group) => piecesOfGroup(group, paint)))], gestures: largestFirst(gesture, fit) };
}

export function stillPictureOf(avatar: Pick<Avatar, "shape" | "hue">, size: number): StillPicture {
  return { size, paths: shownAtRest(movingPictureOf(avatar, size).paths) };
}

const shownAtRest = (pieces: readonly Piece[]): StillPicture["paths"] => pieces.flatMap((piece) => ("part" in piece ? (piece.opacity === 0 ? [] : shownAtRest(piece.paths)) : [piece]));

const part = (target: Target, paths: Piece[], opacity = 1): Part => ({ part: target, opacity, paths });

function piecesOfGroup({ part: name, layers }: Group, paint: Paint): Piece[] {
  const pieces = layers.flatMap((layer) => piecesOfLayer(layer, paint));
  return name === null ? pieces : [part(name, pieces)];
}

function piecesOfLayer({ lamp, runs }: Layer, paint: Paint): Piece[] {
  const pieces = runs.flatMap((run) => piecesOfRun(run, paint));
  return lamp ? [part("lamp", pieces)] : pieces;
}

function piecesOfRun({ lit, paths }: Run, paint: Paint): Piece[] {
  const painted = paths.map(({ fill, d }) => ({ fill: paint(fill), d }));
  return lit ? [...painted, part("glow", [{ fill: paint(HOT), d: paths.map(({ d }) => d).join(""), outline: 0.8 }], 0)] : painted;
}

const HOT = lifted(plain("lamp", "top"), 0.03);
