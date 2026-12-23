import { z } from "zod";
import type { Fit } from "../drawing.ts";
import { glow, poseSchema, type Gesture, type Pose } from "./gesture.ts";

const frameSchema = poseSchema.extend({ easing: z.string().optional(), offset: z.number().min(0).max(1).optional() });
type Frame = z.infer<typeof frameSchema>;

export const playableSchema = z.object({
  smallestSize: z.number(),
  moves: z.array(z.object({ part: z.string(), ms: z.number(), after: z.number(), frames: z.array(frameSchema) })),
});
export type Playable = z.infer<typeof playableSchema>;

export const largestFirst = (gesture: Gesture, fit: Fit): Playable[] => [gesture, LAMPS_ALONE].map((each) => playable(each, fit));

const LAMPS_ALONE: Gesture = { smallestSize: 0, moves: [glow()] };

const playable = ({ smallestSize, moves }: Gesture, fit: Fit): Playable => ({
  smallestSize,
  moves: moves.map(({ target, pose, ms, after, sway }) => ({ part: target, ms, after, frames: outAndHome(pose(fit), sway) })),
});

const LEAVE = "cubic-bezier(.215,.61,.355,1)";
const RETURN = "cubic-bezier(.645,.045,.355,1)";

const outAndHome = (pose: Pose, sway: number): Frame[] =>
  sway > 0
    ? [{ ...pose(0), easing: LEAVE }, { ...pose(1), offset: 0.3, easing: RETURN }, { ...pose(-sway), offset: 0.68, easing: RETURN }, pose(0)]
    : [{ ...pose(0), easing: LEAVE }, { ...pose(1), offset: 0.4, easing: RETURN }, pose(0)];
