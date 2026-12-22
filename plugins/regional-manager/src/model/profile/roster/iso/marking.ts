import { between, lifted, plain, type Fill, type Material, type Side } from "./fill.ts";
import type { Marking, Part } from "./part.ts";
import { boundsOf, grown, project, type Loop, type Point, type Point3 } from "./plane.ts";

export type Surface = { side: Side; offset: Point; toSpace(p: Point): Point3 };

export function surfaceOf({ origin: [x, y, z], space: [xs, ys, zs] }: Part, side: Side): Surface {
  switch (side) {
    case "front":
      return { side, offset: [x, z], toSpace: ([u, v]) => [u, ys[1], v] };
    case "side":
      return { side, offset: [y, z], toSpace: ([u, v]) => [xs[1], u, v] };
    case "top":
      return { side, offset: [x, y], toSpace: ([u, v]) => [u, v, zs[1]] };
    default:
      return side satisfies never;
  }
}

export const placedOn = ({ offset }: Surface, loop: Loop): Loop => loop.map(([u, v]): Point => [offset[0] + u, offset[1] + v]);

export function painted(material: Material, { side, toSpace }: Surface, loop: Loop, rich: boolean): Marking[] {
  const flat = (fill: Fill, outline: Loop): Marking => ({ fill, outline: outline.map((p) => project(toSpace(p))), lamp: material === "lamp" });
  const own = flat(plain(material, side), loop);
  if (rich && material === "glass") return [flat(lifted(plain("body", side), -0.13), grown(loop, 0.1)), own, flat(between("glass-front", `body-${side}`, 0.2), shineOn(loop))];
  if (rich && material === "lamp") return [flat(between("glass-front", "lamp-front", 0.28), grown(loop, 0.13)), own, flat(plain("lamp", "top"), grown(loop, -0.13 * Math.min(1, thicknessOf(loop) / 0.5)))];
  return [own];
}

export function pressedInto(material: Material, { side, toSpace }: Surface, loop: Loop): Marking {
  return { fill: lifted(plain(material, side), -0.11), outline: loop.map((p) => project(toSpace(p))), lamp: false };
}

function thicknessOf(loop: Loop): number {
  const [[u0, u1], [v0, v1]] = boundsOf(loop);
  return Math.min(u1 - u0, v1 - v0);
}

function shineOn(glass: Loop): Loop {
  const [[u0, u1], [v0, v1]] = boundsOf(glass);
  const [wide, tall] = [u1 - u0, v1 - v0];
  const slant = Math.min(wide * 0.3, tall * 0.5);
  const streak = Math.min(wide * 0.3, tall * 0.55);
  const inset = tall * 0.08;
  const from = u1 - slant - streak - wide * 0.12;
  return [
    [from, v0 + inset],
    [from + streak, v0 + inset],
    [from + streak + slant, v1 - inset],
    [from + slant, v1 - inset],
  ];
}
