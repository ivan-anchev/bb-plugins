import type { Plan } from "../iso/kit.ts";
import { disc, rect } from "../iso/plane.ts";
import { gesture, glow, look, shift, tilt } from "../motion/gesture.ts";
import type { Mark } from "../roster.ts";

const legs: Plan = (kit) => kit.box(0.2, 0.3, 0, 1.1, 1.5, 1.1, "rubber").box(1.9, 0.3, 0, 1.1, 1.5, 1.1, "rubber");
const standing: Plan = (kit) => kit.with(legs).box(0, 0, 1.1, 3.2, 2.1, 2, "pale");
const head =
  (x: number, y: number, z: number): Plan =>
  (kit) =>
    kit.box(x, y, z, 3.4, 2.5, 2.3).front("glass", rect(0.35, 0.5, 2.7, 1.3, 0.35)).front("lamp", rect(0.75, 0.9, 1.9, 0.5));

export const bots = {
  boss: {
    name: "Boss",
    plan: (kit) =>
      kit
        .with(standing)
        .patch("rubber", "front", [1.35, 2.1, 3], [1.85, 2.1, 3], [2, 2.1, 1.75], [1.6, 2.1, 1.35], [1.2, 2.1, 1.75])
        .with(head(-0.1, -0.2, 3.1))
        .box(-0.75, 0.5, 1.6, 0.75, 1.2, 1.5)
        .box(3.2, 0.5, 1.6, 0.75, 1.2, 1.5)
        .as("case")
        .box(3.35, -0.3, 0.1, 0.75, 2.8, 1.5, "pale")
        .side("rubber", rect(1.15, 0.6, 0.5, 0.4))
        .as("case")
        .box(3.55, 0.6, 1.6, 0.35, 1, 0.3, "rubber")
        .as("case")
        .box(0.6, 0.3, 5.4, 2, 1.5, 0.5, "pale"),
    gesture: gesture(20, [shift("case", [0, 0, 0.7])]),
  },
  lantern: {
    name: "Lantern",
    plan: (kit) =>
      kit
        .with(standing)
        .with(head(-0.1, -0.2, 3.1))
        .box(3.2, 0.5, 1.6, 0.75, 1.2, 1.5)
        .box(-0.75, 0.5, 1.9, 0.75, 2, 0.8)
        .as("post")
        .rod([-1.4, 2.4, 0.2], [-1.4, 2.4, 4.6], 0.24)
        .as("post")
        .box(-2.2, 1.6, 4.5, 1.6, 1.6, 0.3, "rubber")
        .as("post")
        .box(-2.1, 1.7, 4.8, 1.4, 1.4, 1.5, "lamp")
        .side("rubber", rect(0.6, 0, 0.2, 1.5))
        .as("post")
        .spire(-2.4, 1.4, 6.3, 2, 2, 1, "rubber")
        .as("post"),
    gesture: gesture(16, [shift("post", [0, 0, 0.6]), glow()]),
  },
  guard: {
    name: "Guard",
    plan: (kit) =>
      kit
        .with(standing)
        .with(head(0.3, -0.2, 3.1))
        .box(3.2, 0.5, 1.9, 0.75, 1.2, 0.9)
        .prism("y", [[-2.5, 5], [-2.5, 1.7], [-0.6, -0.4], [1.3, 1.7], [1.3, 5]], 2.6, 3)
        .patch("pale", "front", [-1.95, 3, 4.5], [-1.95, 3, 2], [-0.6, 3, 0.45], [0.75, 3, 2], [0.75, 3, 4.5])
        .patch("rubber", "front", [-0.8, 3, 4.5], [-0.8, 3, 0.7], [-0.4, 3, 0.7], [-0.4, 3, 4.5])
        .as("shield"),
    gesture: gesture(16, [shift("shield", [0, 0.4, 0.6])]),
  },
  sitter: {
    name: "Sitter",
    plan: (kit) =>
      kit
        .box(0, 0, 0, 3.2, 2.1, 2, "pale")
        .with(head(-0.1, -0.2, 2))
        .as("head")
        .box(0.1, 2.1, 0, 1.1, 2, 1)
        .box(0.1, 4.1, 0, 1.1, 0.7, 1.5, "rubber")
        .as("left")
        .box(2, 2.1, 0, 1.1, 2, 1)
        .box(2, 4.1, 0, 1.1, 0.7, 1.5, "rubber")
        .as("right")
        .tube("z", 1.6, 1, 4.3, 0.25, 0.6, "rubber")
        .as("head")
        .box(1, 0.5, 4.9, 1.2, 1, 0.5, "pale")
        .as("head"),
    gesture: gesture(20, [shift("head", [0, 0, -0.3], { ms: 520 }), shift("left", [0, 0, 0.5], { ms: 300 }), shift("right", [0, 0, 0.5], { ms: 300, after: 220 })]),
  },
  umbrella: {
    name: "Umbrella",
    plan: (kit) =>
      kit
        .with(legs)
        .box(0, 0, 1.1, 3.2, 2.1, 1.2, "pale")
        .with(head(-0.1, -0.2, 2.3))
        .rod([3.7, 1.4, 1.4], [3.7, 1.4, 6.2], 0.22)
        .as("umbrella")
        .tube("z", 1.9, 1.2, 5.9, 3, 1.6, "pale", 0.08)
        .as("umbrella")
        .tube("z", 1.9, 1.2, 7.4, 0.28, 0.5, "rubber")
        .as("umbrella"),
    gesture: gesture(16, [tilt("umbrella", [3.7, 1.4, 1.4], 6)]),
  },
  stilts: {
    name: "Stilts",
    plan: (kit) =>
      kit
        .box(0.3, 0.6, 0, 1, 1.4, 0.4, "pale")
        .box(0.5, 0.8, 0.4, 0.6, 0.7, 3.2, "rubber")
        .box(2, 0.6, 0, 1, 1.4, 0.4, "pale")
        .box(2.2, 0.8, 0.4, 0.6, 0.7, 3.2, "rubber")
        .box(0, 0, 3.6, 3.2, 2.5, 2.3)
        .front("glass", disc(1.6, 1.15, 0.95))
        .front("lamp", disc(1.45, 1.3, 0.42))
        .as("head")
        .tube("z", 1.6, 1.2, 5.9, 0.25, 0.7, "rubber")
        .as("head")
        .ball(1.6, 1.2, 6.9, 0.45, "pale")
        .as("head"),
    gesture: gesture(20, [look("head", [1.6, 1.2, 3.6], 9, { sway: 0.6, ms: 600 })]),
  },
  brute: {
    name: "Brute",
    plan: (kit) =>
      kit
        .box(0.4, 0.4, 0, 1, 1.3, 1, "rubber")
        .box(2.2, 0.4, 0, 1, 1.3, 1, "rubber")
        .box(0, 0, 1, 3.6, 2.2, 2.6)
        .front("pale", rect(0.9, 0.6, 1.8, 1.2))
        .box(-1.7, -0.2, 0, 1.7, 2.4, 2, "pale")
        .as("left")
        .box(-1.5, 0.2, 2, 1.5, 1.7, 1.8)
        .as("left")
        .box(3.6, -0.2, 0, 1.7, 2.4, 2, "pale")
        .as("right")
        .box(3.6, 0.2, 2, 1.5, 1.7, 1.8)
        .as("right")
        .box(0.8, 0.4, 3.6, 2, 1.7, 1.4)
        .front("glass", rect(0.2, 0.35, 1.6, 0.7))
        .front("lamp", rect(0.4, 0.5, 1.2, 0.4)),
    gesture: gesture(20, [shift("left", [0, 0, 0.6], { ms: 320 }), shift("right", [0, 0, 0.6], { ms: 320, after: 200 })]),
  },
} satisfies Record<string, Mark>;
