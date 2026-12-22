import type { Avatar } from "../../../../model/profile/avatar.ts";
import type { Plan } from "./iso/kit.ts";
import { bots } from "./marks/bots.ts";
import { heads } from "./marks/heads.ts";
import { machines } from "./marks/machines.ts";
import type { Gesture } from "./motion/gesture.ts";

export type Mark = { name: string; plan: Plan; gesture: Gesture };

export const ROSTER: Record<Avatar["shape"], Mark> = {
  circle: heads.antenna,
  pebble: bots.boss,
  squircle: machines.diver,
  capsule: heads.headset,
  triangle: bots.lantern,
  diamond: machines.strider,
  hexagon: heads.telly,
  star: bots.guard,
  cloud: machines.arm,
  droplet: heads.dish,
  heart: bots.sitter,
  ghost: machines.quad,
  cat: heads.periscope,
  bear: bots.umbrella,
  bunny: machines.satellite,
  amoeba: heads.drum,
  flower: bots.stilts,
  clover: machines.mole,
  leaf: heads.bolts,
  gem: bots.brute,
  bubble: machines.lifter,
};
