import type { Plan } from "../iso/kit.ts";
import { disc, rect } from "../iso/plane.ts";
import { fade, gesture, glow, shift, swing, tilt } from "../motion/gesture.ts";
import type { Mark } from "../roster.ts";

const lens =
  (u: number, v: number, radius: number): Plan =>
  (kit) =>
    kit.front("glass", disc(u, v, radius)).front("lamp", disc(u - 0.1, v + 0.1, radius * 0.5));
const treads =
  (span: number): Plan =>
  (kit) =>
    kit.tread(-0.4, -0.5, 0, 1.1, 4.4, 1.5).tread(span - 0.7, -0.5, 0, 1.1, 4.4, 1.5).side("pale", disc(0.75, 0.75, 0.4)).side("pale", disc(3.65, 0.75, 0.4));
const rotor =
  (x: number, y: number): Plan =>
  (kit) =>
    kit.tube("z", x, y, 2.3, 0.3, 0.9, "rubber").tube("z", x, y, 3.2, 1.6, 0.3, "pale").top("rubber", disc(0, 0, 0.48)).as("rotor");
const slitHead =
  (x: number, y: number, z: number): Plan =>
  (kit) =>
    kit.box(x, y, z, 3, 2.4, 2).front("glass", rect(0.3, 0.45, 2.4, 1.15, 0.3)).front("lamp", rect(0.65, 0.8, 1.6, 0.45));

export const machines = {
  diver: {
    name: "Diver",
    plan: (kit) =>
      kit
        .tube("y", 1.8, -2.6, 2, 0.9, 1, "rubber")
        .tube("y", 1.8, -1.6, 2, 1, 1.2, "body", 1.8)
        .tube("y", 1.8, -0.4, 2, 1.8, 3.4)
        .front("pale", disc(0, 0, 1.45))
        .front("glass", disc(0, 0, 1.1))
        .front("lamp", disc(-0.2, 0.25, 0.5))
        .box(1, 0, 3.6, 1.6, 1.8, 1.2, "pale")
        .tube("z", 1.8, 0.8, 4.8, 0.25, 1, "rubber")
        .tube("y", 1.8, 0.6, 5.9, 0.35, 0.9, "rubber")
        .prism("z", [[3.4, 0.4], [5, 0.1], [5, 1.1], [3.4, 1.8]], 1.8, 2.2, "pale"),
    gesture: gesture(28, [shift("lamp", [0.42, 0, -0.1], { sway: 0.9, ms: 600 })]),
  },
  strider: {
    name: "Strider",
    plan: (kit) =>
      kit
        .box(-1.1, 0.2, 0, 1.2, 2.8, 0.5, "pale")
        .box(-0.9, 0.5, 0.5, 0.8, 0.9, 2, "rubber")
        .box(-1.1, 0.1, 2.4, 1.1, 1.8, 1.7, "pale")
        .box(3.1, 0.2, 0, 1.2, 2.8, 0.5, "pale")
        .box(3.3, 0.5, 0.5, 0.8, 0.9, 2, "rubber")
        .box(3.2, 0.1, 2.4, 1.1, 1.8, 1.7, "pale")
        .box(0, -0.6, 2.6, 3.2, 3.6, 2.9)
        .with(lens(1.6, 1.5, 1.05))
        .as("body")
        .box(0.6, 0, 5.5, 2, 1.8, 0.5, "rubber")
        .as("body"),
    gesture: gesture(16, [shift("body", [0, 0, -0.6])]),
  },
  arm: {
    name: "Arm",
    plan: (kit) =>
      kit
        .tube("z", 1.5, 1, 0, 2, 0.7, "rubber")
        .tube("z", 1.5, 1, 0.7, 1.6, 0.7, "pale")
        .box(0.8, 0.3, 1.4, 1.4, 1.4, 3.4)
        .tube("x", 0.5, 1, 5, 1.05, 2, "pale")
        .side("rubber", disc(0, 0, 0.45))
        .prism("x", [[1.2, 4.6], [4.6, 5.4], [4.6, 6.4], [1.2, 5.8]], 1, 2)
        .as("forearm")
        .box(0.7, 4.5, 5.2, 1.6, 0.8, 1.4, "rubber")
        .front("lamp", disc(0.8, 0.7, 0.38))
        .as("forearm")
        .box(0.5, 5.2, 4.1, 0.5, 0.5, 1.3, "pale")
        .as("forearm")
        .box(2, 5.2, 4.1, 0.5, 0.5, 1.3, "pale")
        .as("forearm"),
    gesture: gesture(16, [swing("forearm", [1.5, 1, 5], 9)]),
  },
  quad: {
    name: "Quad",
    plan: (kit) =>
      kit
        .rod([-1.3, -1.3, 2.3], [4.3, 4.3, 2.3], 0.4)
        .rod([4.3, -1.3, 2.3], [-1.3, 4.3, 2.3], 0.4)
        .with(rotor(-1.3, -1.3))
        .with(rotor(4.3, -1.3))
        .with(rotor(-1.3, 4.3))
        .with(rotor(4.3, 4.3))
        .box(-0.3, -0.3, -1.7, 3.6, 3.6, 3.7)
        .with(lens(1.7, 1.35, 1.1)),
    gesture: gesture(16, [shift("whole", [0, 0, 0.8], { ms: 600 }), fade("rotor", 0.6, { ms: 600 })]),
  },
  satellite: {
    name: "Satellite",
    plan: (kit) =>
      kit
        .box(0, 0, 0, 2.6, 2.6, 3)
        .with(lens(1.3, 1.6, 0.85))
        .box(0.4, 0.4, 3, 1.8, 1.8, 0.5, "pale")
        .box(-1, 0.9, 1.2, 1, 0.6, 0.6, "rubber")
        .box(2.6, 0.9, 1.2, 1, 0.6, 0.6, "rubber")
        .prism("y", rect(-4.4, 0.1, 3.4, 2.8), 1, 1.3, "pale")
        .front("glass", rect(0.25, 0.25, 1.3, 2.3))
        .front("glass", rect(1.85, 0.25, 1.3, 2.3))
        .prism("y", rect(3.6, 0.1, 3.4, 2.8), 1, 1.3, "pale")
        .front("glass", rect(0.25, 0.25, 1.3, 2.3))
        .front("glass", rect(1.85, 0.25, 1.3, 2.3)),
    gesture: gesture(20, [tilt("whole", [1.3, 1.3, 1.5], 8, { sway: 0.4, ms: 600 })]),
  },
  mole: {
    name: "Mole",
    plan: (kit) =>
      kit
        .with(treads(4))
        .box(0, -0.8, 1.2, 3.2, 3.2, 2.8)
        .box(0.6, -0.4, 4, 2, 1.8, 1.1)
        .with(lens(1, 0.55, 0.42))
        .tube("y", 1.6, 2.4, 2.5, 1.6, 0.5, "rubber")
        .tube("y", 1.6, 2.9, 2.5, 1.45, 1, "pale", 0.72)
        .as("drill")
        .tube("y", 1.6, 3.9, 2.5, 1.05, 0.25, "rubber")
        .as("drill")
        .tube("y", 1.6, 4.15, 2.5, 1, 1, "pale", 0.58)
        .as("drill")
        .tube("y", 1.6, 5.15, 2.5, 0.6, 0.2, "rubber")
        .as("drill")
        .tube("y", 1.6, 5.35, 2.5, 0.55, 1, "pale", 0.05)
        .as("drill"),
    gesture: gesture(16, [shift("drill", [0, 0.7, 0])]),
  },
  lifter: {
    name: "Lifter",
    plan: (kit) =>
      kit
        .with(treads(4.2))
        .box(0.5, 0.2, 1.2, 2.4, 2.4, 1.9, "pale")
        .with(slitHead(0.2, 0, 3.4))
        .box(-0.5, 0.6, 1.9, 0.8, 3.4, 0.7, "rubber")
        .as("forks")
        .box(3.1, 0.6, 1.9, 0.8, 3.4, 0.7, "rubber")
        .as("forks")
        .box(-0.3, 3.6, 1.5, 4, 2.2, 0.3, "rubber")
        .as("forks")
        .box(0, 3.7, 1.8, 3.4, 2, 1.8, "pale")
        .front("rubber", rect(1.4, 0, 0.6, 1.8))
        .top("rubber", rect(1.4, 0, 0.6, 2))
        .as("forks")
        .tube("z", 1.7, 1.2, 5.4, 0.22, 0.7, "rubber")
        .ball(1.7, 1.2, 6.4, 0.4, "lamp"),
    gesture: gesture(20, [shift("forks", [0, 0, 0.7]), glow()]),
  },
} satisfies Record<string, Mark>;
