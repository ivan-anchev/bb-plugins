import { disc, rect, type Point, type Point3 } from "../iso/plane.ts";
import { gesture, glow, look, shift, tilt } from "../motion/gesture.ts";
import type { Mark } from "../roster.ts";

const TRACE_LINE: readonly Point[] = [
  [0.8, 2.2],
  [1.5, 2.2],
  [2, 3.2],
  [2.7, 1.5],
  [3.1, 2.2],
  [3.8, 2.2],
];
const traceEdge = (offset: number) => TRACE_LINE.map(([x, z]): Point3 => [x, 2.8, z + offset]);
const TRACE = [...traceEdge(0.23), ...traceEdge(-0.23).reverse()];

export const heads = {
  antenna: {
    name: "Antenna",
    plan: (kit) =>
      kit
        .box(0.6, 0.6, 0, 2, 1.8, 0.5, "rubber")
        .box(0, 0, 0.5, 3.2, 3, 3.2)
        .front("glass", rect(0.35, 0.9, 2.5, 1.6, 0.4))
        .front("lamp", rect(0.7, 1.3, 0.6, 0.85))
        .front("lamp", rect(1.9, 1.3, 0.6, 0.85))
        .box(3.2, 0.8, 1.4, 0.6, 1.3, 1.3, "pale")
        .box(-0.6, 0.8, 1.4, 0.6, 1.3, 1.3, "pale")
        .tube("z", 1.6, 1.5, 3.7, 0.28, 1.7, "rubber")
        .as("mast")
        .ball(1.6, 1.5, 6, 0.85, "pale")
        .as("mast"),
    gesture: gesture(20, [tilt("mast", [1.6, 1.5, 3.7], 9, { sway: 0.5, ms: 560 }), glow()]),
  },
  headset: {
    name: "Headset",
    plan: (kit) =>
      kit
        .box(0.7, 0.3, 0, 3.2, 3.2, 3.8)
        .front("glass", rect(0.35, 1.5, 2.5, 1.5, 0.4))
        .front("lamp", rect(0.7, 2, 1.8, 0.5))
        .tube("x", 0.1, 1.9, 1.9, 1.2, 0.6, "rubber")
        .tube("x", 3.9, 1.9, 1.9, 1.25, 0.7, "pale")
        .side("rubber", disc(0, 0, 0.6))
        .box(0.4, 1.5, 3.8, 3.9, 0.8, 0.4, "pale")
        .rod([4.4, 2.8, 1.2], [3.2, 4.4, 0.4], 0.22)
        .as("mic")
        .ball(3, 4.4, 0.5, 0.32, "pale")
        .as("mic"),
    gesture: gesture(28, [tilt("mic", [4.4, 2.8, 1.2], -15), glow({ after: 80 })]),
  },
  telly: {
    name: "Telly",
    plan: (kit) =>
      kit
        .box(1, 0.6, 0, 2.6, 1.8, 0.5, "rubber")
        .box(0, 0, 0.5, 4.6, 2.8, 3.7)
        .front("glass", rect(0.4, 0.45, 3.8, 2.8, 0.5))
        .patch("lamp", "front", ...TRACE)
        .rod([2.3, 1.5, 4.2], [0.8, 1.5, 6], 0.26)
        .as("left")
        .rod([2.3, 1.5, 4.2], [3.8, 1.5, 6.2], 0.26)
        .as("right")
        .box(1.6, 0.9, 4.2, 1.4, 1.2, 0.35, "pale"),
    gesture: gesture(28, [tilt("left", [2.3, 1.5, 4.2], 13), tilt("right", [2.3, 1.5, 4.2], -13), glow()]),
  },
  dish: {
    name: "Dish",
    plan: (kit) =>
      kit
        .box(0.2, 0.2, 0, 3.4, 3.4, 2.7)
        .front("glass", disc(1.7, 1.35, 1))
        .front("lamp", disc(1.55, 1.5, 0.45))
        .tube("z", 1.9, 1.7, 2.7, 0.4, 1, "rubber")
        .plate([1.9, 1.5, 4.7], [1.75, 0, 0], [0, -1.2, 1.2], "body", "side")
        .as("dish")
        .plate([1.9, 1.75, 4.85], [1.6, 0, 0], [0, -1.1, 1.1], "pale")
        .as("dish")
        .rod([1.9, 1.75, 4.85], [1.9, 3, 5.9], 0.16)
        .as("dish")
        .ball(1.9, 3, 5.9, 0.32, "lamp")
        .as("dish"),
    gesture: gesture(28, [look("dish", [1.9, 1.7, 3.7], 9, { sway: 0.7, ms: 600 })]),
  },
  periscope: {
    name: "Periscope",
    plan: (kit) =>
      kit
        .box(0, 0, 0, 3.6, 3.6, 2.1)
        .front("glass", rect(0.5, 0.5, 2.6, 1, 0.2))
        .front("lamp", rect(0.8, 0.8, 1, 0.4))
        .tube("z", 1.8, 1.8, 2.1, 0.75, 1.6, "pale")
        .tube("y", 1.8, 0.8, 4.6, 1.3, 2.7)
        .front("glass", disc(0, 0, 0.98))
        .front("lamp", disc(-0.05, 0.05, 0.5))
        .as("scope"),
    gesture: gesture(20, [look("scope", [1.8, 1.8, 4.6], 10, { sway: 0.7, ms: 600 })]),
  },
  drum: {
    name: "Drum",
    plan: (kit) =>
      kit
        .tube("z", 0, 0, 0, 1.4, 0.5, "rubber")
        .tube("z", 0, 0, 0.5, 1.9, 3.1)
        .band("glass", 1.9, 28, 118, 0.8, 1.5)
        .band("lamp", 1.9, 42, 62, 1.2, 0.7)
        .band("lamp", 1.9, 82, 102, 1.2, 0.7)
        .tube("z", 0, 0, 3.6, 2.05, 0.45, "pale")
        .rod([-0.4, 0, 4.05], [-1.6, 0, 6.1], 0.26)
        .as("left")
        .rod([0.4, 0, 4.05], [1.6, 0, 6.1], 0.26)
        .as("right")
        .ball(-1.6, 0, 6.3, 0.5, "pale")
        .as("left")
        .ball(1.6, 0, 6.3, 0.5, "pale")
        .as("right"),
    gesture: gesture(28, [tilt("left", [-0.4, 0, 4.05], -10, { ms: 320 }), tilt("right", [0.4, 0, 4.05], 10, { ms: 320, after: 200 })]),
  },
  bolts: {
    name: "Bolts",
    plan: (kit) =>
      kit
        .box(0.5, 0.5, 0, 1.8, 1.6, 0.5, "rubber")
        .box(0, 0, 0.5, 2.8, 2.6, 4.4)
        .front("glass", rect(0.3, 2.3, 2.2, 1.4, 0.35))
        .front("lamp", rect(0.55, 2.7, 0.6, 0.6))
        .front("lamp", rect(1.65, 2.7, 0.6, 0.6))
        .front("rubber", rect(0.6, 0.9, 1.6, 0.5))
        .tube("x", 2.8, 1.3, 2.1, 0.4, 0.9, "rubber")
        .tube("x", 3.7, 1.3, 2.1, 0.85, 0.45, "pale")
        .as("left")
        .tube("x", -0.9, 1.3, 2.1, 0.4, 0.9, "rubber")
        .tube("x", -1.35, 1.3, 2.1, 0.85, 0.45, "pale")
        .as("right")
        .box(-0.2, -0.2, 4.9, 3.2, 3, 0.7, "pale"),
    gesture: gesture(20, [shift("left", [-0.6, 0, 0]), shift("right", [0.6, 0, 0]), glow()]),
  },
} satisfies Record<string, Mark>;
