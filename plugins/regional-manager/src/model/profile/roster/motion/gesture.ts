import { z } from "zod";
import type { Fit } from "../drawing.ts";
import type { PartName } from "../iso/part.ts";
import { project, type Point, type Point3 } from "../iso/plane.ts";

export type Target = PartName | "lamp" | "glow" | "whole";
export const poseSchema = z.object({ transform: z.string().optional(), transformOrigin: z.string().optional(), opacity: z.number().optional() });
export type Pose = (amount: number) => z.infer<typeof poseSchema>;
export type Move = { target: Target; pose(fit: Fit): Pose; ms: number; after: number; sway: number };
export type Gesture = { smallestSize: number; moves: readonly Move[] };

type Timing = Partial<Pick<Move, "ms" | "after" | "sway">>;
const move = (target: Target, pose: Move["pose"], { ms = 460, after = 0, sway = 0 }: Timing = {}): Move => ({ target, pose, ms, after, sway });

export const gesture = (smallestSize: number, moves: readonly Move[]): Gesture => ({ smallestSize, moves });

export const shift = (target: Target, by: Point3, timing?: Timing): Move =>
  move(
    target,
    ({ scale }) => {
      const [x, y] = project(by);
      return (amount) => ({ transform: `translate(${px(x * scale * amount)},${px(y * scale * amount)})` });
    },
    timing,
  );

type Slant = readonly [number, number, number, number];
const FRONT: Slant = [-2, 1, 0, -2];
const FLANK: Slant = [2, 1, 0, -2];

export const tilt = (target: Target, about: Point3, degrees: number, timing?: Timing): Move => move(target, turnedWithin(FRONT, about, degrees), timing);
export const swing = (target: Target, about: Point3, degrees: number, timing?: Timing): Move => move(target, turnedWithin(FLANK, about, degrees), timing);
export const look = (target: Target, about: Point3, degrees: number, timing?: Timing): Move => move(target, (fit) => (amount) => ({ transform: `skewY(${degrees * amount}deg)`, transformOrigin: originAt(about, fit) }), timing);
export const fade = (target: Target, to: number, timing?: Timing): Move => move(target, () => (amount) => ({ opacity: 1 - (1 - to) * amount }), timing);
export const glow = (timing?: Timing): Move => move("glow", () => (amount) => ({ opacity: 0.8 * amount }), timing);

function turnedWithin(slant: Slant, about: Point3, degrees: number): Move["pose"] {
  const [a, b, c, d] = slant;
  const determinant = a * d - b * c;
  const upright = [d, -b, -c, a].map((v) => v / determinant);
  return (fit) => (amount) => ({ transform: `matrix(${slant.join()},0,0) rotate(${degrees * amount}deg) matrix(${upright.join()},0,0)`, transformOrigin: originAt(about, fit) });
}

function originAt(spot: Point3, { scale, dx, dy }: Fit): string {
  const [x, y]: Point = project(spot);
  return `${px(x * scale + dx)} ${px(y * scale + dy)}`;
}
const px = (value: number): string => `${Math.round(value * 100) / 100}px`;
