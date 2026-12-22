import type { Face, Material } from "./fill.ts";
import type { Bounds, Box, Loop, Point3 } from "./plane.ts";

export type PartName = "mast" | "mic" | "left" | "right" | "dish" | "scope" | "case" | "post" | "shield" | "head" | "umbrella" | "body" | "forearm" | "rotor" | "drill" | "forks";

export type Marking = Face & { lamp: boolean };
export type Footprint = { base: Loop; bottom: number };
export type Platform = { base: Loop; cap: Loop; top: number; bottom: number };

export type Part = {
  name: PartName | null;
  material: Material;
  origin: Point3;
  room: Box;
  space: Box;
  seen: Bounds;
  faces: readonly Face[];
  markings: readonly Marking[];
  footprint: Footprint | null;
  platform: Platform | null;
};
