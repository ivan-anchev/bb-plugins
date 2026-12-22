import { plain, type Face, type Material, type Side } from "./fill.ts";
import { painted, placedOn, pressedInto, surfaceOf, type Surface } from "./marking.ts";
import { backToFront } from "./order.ts";
import type { Footprint, Marking, Part, PartName, Platform } from "./part.ts";
import { boundsOf, boxOf, disc, fromSpace, pill, project, rect, stretched, toSpace, type Axis, type Loop, type Point, type Point3, type Span } from "./plane.ts";
import { shadowsOn } from "./shadow.ts";
import { ballFaces, prismFaces, type Shading } from "./solid.ts";

export type Plan = (kit: Kit) => Kit;

export interface Kit {
  with(assembly: Plan): Kit;
  as(name: PartName): Kit;
  prism(axis: Axis, profile: Loop, from: number, to: number, material?: Material): Kit;
  box(x: number, y: number, z: number, wide: number, deep: number, tall: number, material?: Material): Kit;
  tube(axis: Axis, x: number, y: number, z: number, radius: number, length: number, material?: Material, endScale?: number): Kit;
  tread(x: number, y: number, z: number, wide: number, deep: number, tall: number): Kit;
  spire(x: number, y: number, z: number, wide: number, deep: number, tall: number, material: Material): Kit;
  ball(x: number, y: number, z: number, radius: number, material: Material): Kit;
  rod(from: Point3, to: Point3, halfWidth: number): Kit;
  plate(centre: Point3, u: Point3, v: Point3, material: Material, side?: Side): Kit;
  front(material: Material, loop: Loop): Kit;
  side(material: Material, loop: Loop): Kit;
  top(material: Material, loop: Loop): Kit;
  band(material: Material, radius: number, fromDegrees: number, toDegrees: number, z: number, tall: number): Kit;
  patch(material: Material, side: Side, ...corners: Point3[]): Kit;
}

export type PlacedFace = Face & { part: PartName | null; lamp: boolean };

export type Grain = { grid: number | null; rich: boolean };

export function assembled(plan: Plan, { grid, rich }: Grain): PlacedFace[] {
  const parts: Part[] = [];
  const shading: Shading = { steps: rich ? 14 : 3, rims: rich };

  const last = (): Part => parts[parts.length - 1];
  function change(fields: Partial<Part>): Kit {
    parts[parts.length - 1] = { ...last(), ...fields };
    return kit;
  }
  const mark = (markings: readonly Marking[]): Kit => change({ markings: [...last().markings, ...markings] });
  const paint = (material: Material, surface: Surface, loop: Loop): Kit => mark(painted(material, surface, onGrid(loop, grid, material === "lamp" ? 2 : 1), rich));
  const paintSide = (material: Material, side: Side, loop: Loop): Kit => {
    const surface = surfaceOf(last(), side);
    return paint(material, surface, placedOn(surface, loop));
  };

  type Placed = { material: Material; origin: Point3; corners: readonly Point3[]; planned?: readonly Point3[]; faces: readonly Face[]; footprint?: Footprint; platform?: Platform };
  function place({ material, origin, corners, planned = corners, faces, footprint = undefined, platform = undefined }: Placed): Kit {
    const seen = boundsOf(faces.flatMap(({ outline }) => outline));
    parts.push({ name: null, material, origin, room: boxOf(planned), space: boxOf(corners), seen, faces, markings: [], footprint: footprint ?? null, platform: platform ?? null });
    return kit;
  }

  type Pushed = { axis: Axis; profile: Loop; from: number; to: number; material: Material; endScale?: number; originAt?: "corner" | "centre" };
  function pushed({ axis, profile, from, to, material, endScale = 1, originAt = "corner" }: Pushed): Kit {
    const base = onGrid(profile, grid, 1);
    const start = snapped(from, grid);
    const end = Math.max(snapped(to, grid), start + (grid ?? THINNEST));
    const middle = middleOf(base);
    const shrink = ([u, v]: Point): Point => [middle[0] + (u - middle[0]) * endScale, middle[1] + (v - middle[1]) * endScale];
    const { corners, cap, faces } = prismFaces({ axis, profile: base, from: start, to: end, material, shrink }, shading);
    return place({
      material,
      origin: originAt === "centre" ? toSpace(axis, middle, start) : lowestOf(corners),
      corners,
      planned: [from, to].flatMap((along) => profile.map((p) => toSpace(axis, p, along))),
      faces,
      footprint: axis === "z" ? { base, bottom: start } : { base: groundUnder(corners), bottom: lowestOf(corners)[2] },
      platform: axis === "z" ? { base, cap, top: end, bottom: start } : undefined,
    });
  }

  function boltedPanels(wide: number, deep: number, tall: number): Kit {
    const radius = cornerRadius(wide, deep);
    const press = (side: Side, loop: Loop): Marking => {
      const surface = surfaceOf(last(), side);
      return pressedInto(last().material, surface, placedOn(surface, loop));
    };
    return mark([
      press("front", rect(radius, SEAM_AT, wide - 2 * radius, SEAM)),
      press("side", rect(radius, SEAM_AT, deep - 2 * radius, SEAM)),
      ...[0.5, deep - 0.62].map((u) => press("side", disc(u, tall - 0.42, 0.12, 12))),
    ]);
  }

  const kit: Kit = {
    with: (assembly) => assembly(kit),
    as: (name) => change({ name }),
    prism: (axis, profile, from, to, material = "body") => pushed({ axis, profile, from, to, material }),
    box(x, y, z, wide, deep, tall, material = "body") {
      pushed({ axis: "z", profile: rect(x, y, wide, deep, rich ? cornerRadius(wide, deep) : 0), from: z, to: z + tall, material });
      return rich && material === "body" && Math.min(wide, deep, tall) > SMALLEST_SHELL ? boltedPanels(wide, deep, tall) : kit;
    },
    tube(axis, x, y, z, radius, length, material = "body", endScale = 1) {
      const { across, along } = fromSpace(axis, [x, y, z]);
      return pushed({ axis, profile: disc(...across, radius), from: along, to: along + length, material, endScale, originAt: "centre" });
    },
    tread: (x, y, z, wide, deep, tall) => pushed({ axis: "x", profile: pill(y, z, deep, tall), from: x, to: x + wide, material: "rubber" }),
    spire: (x, y, z, wide, deep, tall, material) => pushed({ axis: "z", profile: rect(x, y, wide, deep), from: z, to: z + tall, material, endScale: 0 }),
    ball(x, y, z, r, material) {
      const reach: Point3[] = [
        [x - r, y - r, z - r],
        [x + r, y + r, z + r],
      ];
      return place({ material, origin: [x, y, z], corners: reach, faces: ballFaces([x, y, z], r, material, { ...shading, steps: rich ? 9 : 1 }) });
    },
    rod: (from, to, halfWidth) => place({ material: "rubber", origin: from, corners: [from, to], faces: rodFaces(project(from), project(to), halfWidth, rich) }),
    plate(centre, u, v, material, side = "top") {
      const rim = disc(0, 0, 1).map(([a, b]): Point3 => [centre[0] + u[0] * a + v[0] * b, centre[1] + u[1] * a + v[1] * b, centre[2] + u[2] * a + v[2] * b]);
      return place({ material, origin: centre, corners: rim, faces: [{ fill: plain(material, side), outline: rim.map(project) }] });
    },
    front: (material, loop) => paintSide(material, "front", loop),
    side: (material, loop) => paintSide(material, "side", loop),
    top: (material, loop) => paintSide(material, "top", loop),
    band(material, radius, fromDegrees, toDegrees, z, tall) {
      const { origin } = last();
      const wrapped: Surface = { side: "front", offset: [0, origin[2]], toSpace: ([degrees, height]) => onDrum(origin, radius, degrees, height) };
      return paint(material, wrapped, placedOn(wrapped, rect(fromDegrees, z, toDegrees - fromDegrees, tall)));
    },
    patch: (material, side, ...corners) => mark([{ fill: plain(material, side), outline: corners.map(project), lamp: material === "lamp" }]),
  };

  plan(kit);
  return backToFront(parts).flatMap((part) => [...[...part.faces, ...shadowsOn(part, parts)].map((face) => ({ ...face, lamp: false })), ...part.markings].map((face) => ({ ...face, part: part.name })));
}

const THINNEST = 1e-3;
const SMALLEST_SHELL = 1.9;
const SEAM = 0.075;
const SEAM_AT = 0.34;

const cornerRadius = (wide: number, deep: number): number => Math.min(0.42, wide * 0.16, deep * 0.16);
const snapped = (value: number, grid: number | null): number => (grid === null ? value : Math.round(value / grid) * grid);

function onGrid(loop: Loop, grid: number | null, leastCells: number): Loop {
  if (grid === null) return loop;
  const settled = ([a, b]: Span): Span => {
    const size = Math.max(leastCells * grid, snapped(b - a, grid));
    const start = snapped((a + b - size) / 2, grid);
    return [start, start + size];
  };
  const [us, vs] = boundsOf(loop);
  return stretched(loop, [settled(us), settled(vs)]);
}

function middleOf(loop: Loop): Point {
  const [[u0, u1], [v0, v1]] = boundsOf(loop);
  return [(u0 + u1) / 2, (v0 + v1) / 2];
}

function lowestOf(corners: readonly Point3[]): Point3 {
  const [xs, ys, zs] = boxOf(corners);
  return [xs[0], ys[0], zs[0]];
}

function groundUnder(corners: readonly Point3[]): Loop {
  const [[x0, x1], [y0, y1]] = boxOf(corners);
  return rect(x0, y0, x1 - x0, y1 - y0);
}

function onDrum([x, y]: Point3, radius: number, degrees: number, z: number): Point3 {
  const angle = (degrees * Math.PI) / 180;
  return [x + radius * Math.cos(angle), y + radius * Math.sin(angle), z];
}

function rodFaces(from: Point, to: Point, halfWidth: number, rich: boolean): Face[] {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const flip = to[0] < from[0] || (to[0] === from[0] && to[1] > from[1]) ? -1 : 1;
  const across: Point = [((-(to[1] - from[1]) / length) * halfWidth) * flip, (((to[0] - from[0]) / length) * halfWidth) * flip];
  const beside = ([x, y]: Point, share: number): Point => [x + across[0] * share, y + across[1] * share];
  const strip = (side: Side, near: number, far: number): Face => ({ fill: plain("rubber", side), outline: [beside(from, near), beside(to, near), beside(to, far), beside(from, far)] });
  return [strip("front", -1, 1), ...(rich ? [strip("top", -0.7, -0.15), strip("side", 0.45, 1)] : [])];
}
