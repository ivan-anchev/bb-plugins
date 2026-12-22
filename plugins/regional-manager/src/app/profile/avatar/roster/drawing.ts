import { fillKey, isLit, type Fill } from "./iso/fill.ts";
import { assembled, type Plan, type PlacedFace } from "./iso/kit.ts";
import type { PartName } from "./iso/part.ts";
import { boundsOf, type Loop, type Point, type Span } from "./iso/plane.ts";
import { remembered } from "./remembered.ts";

export type Fit = { scale: number; dx: number; dy: number };
export type Path = { fill: Fill; d: string };
export type Run = { lit: boolean; paths: readonly Path[] };
export type Layer = { lamp: boolean; runs: readonly Run[] };
export type Group = { part: PartName | null; layers: readonly Layer[] };
export type Drawing = { groups: readonly Group[]; fit: Fit };

const RICH_FROM = 40;

export const drawingOf = (plan: Plan, size: number): Drawing => drawingsOf(plan)(size);

const drawingsOf = remembered((plan: Plan) => remembered((size: number) => drawnToFill(plan, size)));

const HALF_PIXEL_IN_UNITS = 0.25;
const SHRINK = 0.985;

function drawnToFill(plan: Plan, size: number): Drawing {
  const rich = size >= RICH_FROM;
  const unsnapped = extentOf(assembled(plan, { grid: null, rich }));
  let scale = size / Math.max(unsnapped.wide, unsnapped.tall);
  for (;;) {
    const faces = assembled(plan, { grid: HALF_PIXEL_IN_UNITS / scale, rich });
    const { xs, ys, wide, tall } = extentOf(faces);
    if (Math.max(wide, tall) * scale <= size + 0.01) {
      const fit = { scale, dx: centred(xs, scale, size), dy: centred(ys, scale, size) };
      return { groups: groupsOf(joined(pathsOf(faces, fit))), fit };
    }
    scale *= SHRINK;
  }
}

function extentOf(faces: readonly PlacedFace[]) {
  const [xs, ys] = boundsOf(faces.flatMap(({ outline }) => outline));
  return { xs, ys, wide: xs[1] - xs[0], tall: ys[1] - ys[0] };
}

function centred([low, high]: Span, scale: number, size: number): number {
  const wholePixelMargin = Math.round(size - (high - low) * scale) / 2;
  return Math.round((wholePixelMargin - low * scale) * 4) / 4;
}

type PlacedPath = Path & Pick<PlacedFace, "part" | "lamp">;

const pathsOf = (faces: readonly PlacedFace[], { scale, dx, dy }: Fit): PlacedPath[] =>
  faces.map(({ fill, outline, part, lamp }) => ({ fill, part, lamp, d: pathData(outline.map(([x, y]): Point => [x * scale + dx, y * scale + dy])) })).filter(({ d }) => d !== "");

function pathData(outline: Loop): string {
  const hundredths = outline.map(([x, y]): Point => [Math.round(x * 100), Math.round(y * 100)]);
  const [start, ...rest] = hundredths.filter(([x, y], i) => {
    const [beforeX, beforeY] = hundredths[(i || hundredths.length) - 1];
    return x !== beforeX || y !== beforeY;
  });
  if (rest.length < 2) return "";
  const steps = rest.map(([x, y], i) => {
    const [beforeX, beforeY] = i === 0 ? start : rest[i - 1];
    return pair(x - beforeX, y - beforeY);
  });
  return `M${pair(...start)}l${steps.join(" ")}z`;
}
const pair = (x: number, y: number): string => `${shortest(x)}${y < 0 ? "" : " "}${shortest(y)}`;
const shortest = (hundredths: number): string => String(hundredths / 100).replace(/^(-?)0\./, "$1.");

function joined(paths: readonly PlacedPath[]): PlacedPath[] {
  const sameTone = (a: PlacedPath, b: PlacedPath) => fillKey(a.fill) === fillKey(b.fill) && a.part === b.part && a.lamp === b.lamp;
  return runsBy(paths, sameTone).map((run) => ({ ...run[0], d: run.map(({ d }) => d).join("") }));
}

const groupsOf = (paths: readonly PlacedPath[]): Group[] =>
  runsBy(paths, (a, b) => a.part === b.part).map((group) => ({
    part: group[0].part,
    layers: runsBy(group, (a, b) => a.lamp === b.lamp).map((layer) => ({
      lamp: layer[0].lamp,
      runs: runsBy(layer, (a, b) => isLit(a.fill) === isLit(b.fill)).map((run) => ({ lit: isLit(run[0].fill), paths: run.map(({ fill, d }) => ({ fill, d })) })),
    })),
  }));

function runsBy<Item>(items: readonly Item[], alike: (a: Item, b: Item) => boolean): Item[][] {
  const runs: Item[][] = [];
  for (const item of items) {
    const run = runs.at(-1);
    if (run !== undefined && alike(run[0], item)) run.push(item);
    else runs.push([item]);
  }
  return runs;
}
