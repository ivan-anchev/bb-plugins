import { lifted, plain, type Face, type Material, type Side } from "./fill.ts";
import type { Footprint, Part, Platform } from "./part.ts";
import { areaOf, boundsOf, clippedToConvex, hullOf, project, type Point, type Point3, type Span } from "./plane.ts";

const SHADE = -0.1;
const THROW: Point = [0.38, -0.1];
const DROP = 0.4;
const RESTING = 0.12;
const OVERHANG = 0.08;
const SPECK = 0.02;
const MOST_CORNERS_OF_A_BOX = 30;

export function shadowsOn(part: Part, parts: readonly Part[]): Face[] {
  const { platform, material } = part;
  if (platform === null) return [];
  return parts.flatMap((load) => {
    if (load === part || load.footprint === null || Math.abs(load.footprint.bottom - platform.top) >= RESTING) return [];
    return [...castOnTop(platform, load.footprint, material), ...castUnderOverhang(part, platform, load.footprint)];
  });
}

function castOnTop({ cap, top }: Platform, { base }: Footprint, material: Material): Face[] {
  const thrown = hullOf([...base, ...base.map(([x, y]): Point => [x + THROW[0], y + THROW[1]])]);
  const shade = clippedToConvex(thrown, cap);
  if (shade.length <= 2 || Math.abs(areaOf(shade)) <= SPECK) return [];
  return [{ fill: shaded(material, "top"), outline: shade.map(([x, y]) => project([x, y, top])) }];
}

function castUnderOverhang({ space: [xs, ys], material }: Part, { base, top, bottom }: Platform, load: Footprint): Face[] {
  if (base.length > MOST_CORNERS_OF_A_BOX) return [];
  const [loadXs, loadYs] = boundsOf(load.base);
  const drop = Math.min(DROP, (top - bottom) * 0.4);
  function strip(side: Side, [from, to]: Span, at: (along: number, z: number) => Point3): Face[] {
    if (to <= from) return [];
    return [{ fill: shaded(material, side), outline: [at(from, top), at(to, top), at(to, top - drop), at(from, top - drop)].map(project) }];
  }
  return [
    ...(loadYs[1] > ys[1] + OVERHANG && loadXs[0] < xs[1] ? strip("front", shared(loadXs, xs), (x, z) => [x, ys[1], z]) : []),
    ...(loadXs[1] > xs[1] + OVERHANG && loadYs[0] < ys[1] ? strip("side", shared(loadYs, ys), (y, z) => [xs[1], y, z]) : []),
  ];
}

const shaded = (material: Material, side: Side) => lifted(plain(material, side), SHADE);
const shared = (a: Span, b: Span): Span => [Math.max(a[0], b[0]), Math.min(a[1], b[1])];
