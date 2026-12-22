export type Point = readonly [number, number];
export type Point3 = readonly [number, number, number];
export type Loop = readonly Point[];
export type Span = readonly [number, number];
export type Bounds = readonly [Span, Span];
export type Box = readonly [Span, Span, Span];
export type Axis = "x" | "y" | "z";

export const project = ([x, y, z]: Point3): Point => [2 * (y - x), x + y - 2 * z];

const TO_SPACE: Record<Axis, (across: Point, along: number) => Point3> = {
  x: ([u, v], along) => [along, u, v],
  y: ([u, v], along) => [u, along, v],
  z: ([u, v], along) => [u, v, along],
};
export const toSpace = (axis: Axis, across: Point, along: number): Point3 => TO_SPACE[axis](across, along);

const FROM_SPACE: Record<Axis, (spot: Point3) => { across: Point; along: number }> = {
  x: ([x, y, z]) => ({ across: [y, z], along: x }),
  y: ([x, y, z]) => ({ across: [x, z], along: y }),
  z: ([x, y, z]) => ({ across: [x, y], along: z }),
};
export const fromSpace = (axis: Axis, spot: Point3) => FROM_SPACE[axis](spot);

export const rect = (u: number, v: number, wide: number, tall: number, radius = 0): Loop =>
  radius > 0
    ? rounded(u, v, wide, tall, radius)
    : [
        [u, v],
        [u + wide, v],
        [u + wide, v + tall],
        [u, v + tall],
      ];

const DISC_CORNERS = 32;
export const disc = (u: number, v: number, radius: number, corners = DISC_CORNERS): Loop =>
  Array.from({ length: corners }, (_, i): Point => {
    const angle = (i * 2 * Math.PI) / corners;
    return [u + radius * Math.cos(angle), v + radius * Math.sin(angle)];
  });

export const pill = (u: number, v: number, wide: number, tall: number): Loop => rounded(u, v, wide, tall, tall / 2);

const STEPS_PER_CORNER = 5;
function rounded(u: number, v: number, wide: number, tall: number, radius: number): Loop {
  const corner = (cu: number, cv: number, quarter: number): Loop =>
    Array.from({ length: STEPS_PER_CORNER + 1 }, (_, i): Point => {
      const angle = ((quarter + i / STEPS_PER_CORNER) * Math.PI) / 2;
      return [cu + radius * Math.cos(angle), cv + radius * Math.sin(angle)];
    });
  return [
    ...corner(u + wide - radius, v + radius, -1),
    ...corner(u + wide - radius, v + tall - radius, 0),
    ...corner(u + radius, v + tall - radius, 1),
    ...corner(u + radius, v + radius, 2),
  ];
}

const spanOf = (values: readonly number[]): Span => [Math.min(...values), Math.max(...values)];
export const boundsOf = (loop: Loop): Bounds => [spanOf(loop.map(([u]) => u)), spanOf(loop.map(([, v]) => v))];
export const boxOf = (spots: readonly Point3[]): Box => [spanOf(spots.map(([x]) => x)), spanOf(spots.map(([, y]) => y)), spanOf(spots.map(([, , z]) => z))];

export function grown(loop: Loop, by: number): Loop {
  const [[u0, u1], [v0, v1]] = boundsOf(loop);
  return stretched(loop, [
    [u0 - by, u1 + by],
    [v0 - by, v1 + by],
  ]);
}

export function stretched(loop: Loop, [toU, toV]: Bounds): Loop {
  const [fromU, fromV] = boundsOf(loop);
  return loop.map(([u, v]): Point => [moved(u, fromU, toU), moved(v, fromV, toV)]);
}
const moved = (value: number, [a, b]: Span, [c, d]: Span): number => (b > a ? c + ((value - a) / (b - a)) * (d - c) : c);

export const areaOf = (loop: Loop): number =>
  loop.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = loop[(i + 1) % loop.length];
    return sum + x * nextY - nextX * y;
  }, 0) / 2;

export function clippedToConvex(loop: Loop, mask: Loop): Loop {
  const winding = Math.sign(areaOf(mask));
  return mask.reduce((kept, from, i) => clippedToEdge(kept, from, mask[(i + 1) % mask.length], winding), loop);
}
function clippedToEdge(loop: Loop, from: Point, to: Point, winding: number): Loop {
  const inside = (p: Point) => winding * ((to[0] - from[0]) * (p[1] - from[1]) - (to[1] - from[1]) * (p[0] - from[0]));
  return loop.flatMap((p, i): Loop => {
    const next = loop[(i + 1) % loop.length];
    const [here, there] = [inside(p), inside(next)];
    const cut = here / (here - there);
    const crossing: Loop = here * there < 0 ? [[p[0] + (next[0] - p[0]) * cut, p[1] + (next[1] - p[1]) * cut]] : [];
    return here >= 0 ? [p, ...crossing] : crossing;
  });
}

export function hullOf(points: Loop): Loop {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return [...halfHull(sorted), ...halfHull([...sorted].reverse())];
}
function halfHull(sorted: Loop): Loop {
  const chain: Point[] = [];
  for (const p of sorted) {
    while (chain.length >= 2 && turnOf(chain[chain.length - 2], chain[chain.length - 1], p) <= 0) chain.pop();
    chain.push(p);
  }
  return chain.slice(0, -1);
}
const turnOf = (o: Point, a: Point, b: Point): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
