import { between, lifted, plain, type Face, type Fill, type Material, type Side } from "./fill.ts";
import { areaOf, hullOf, project, toSpace, type Axis, type Loop, type Point, type Point3 } from "./plane.ts";

export type Shading = { steps: number; rims: boolean };

const RIM = 0.11;
const RIM_LIGHT = 0.075;
const CAP_SIDE: Record<Axis, Side> = { x: "side", y: "front", z: "top" };
const WALL_SIDES: Record<Axis, readonly [Side, Side]> = { x: ["front", "top"], y: ["side", "top"], z: ["side", "front"] };

type Prism = { axis: Axis; profile: Loop; from: number; to: number; material: Material; shrink(p: Point): Point };

export function prismFaces({ axis, profile, from, to, material, shrink }: Prism, { steps, rims }: Shading): { corners: Point3[]; cap: Loop; faces: Face[] } {
  const back = profile.map((p) => toSpace(axis, p, from));
  const capLoop = profile.map(shrink);
  const front = capLoop.map((p) => toSpace(axis, p, to));
  const length = Math.abs(to - from);
  const rimmed = front.map((p, i) => towards(p, back[i], RIM / length));
  const walls = wallsOf(axis, profile, material, steps);
  const wallTo = (far: readonly Point3[], edges: readonly number[]): Loop => [...edges.map((i) => front[i]), ...[...edges].reverse().map((i) => far[i])].map(project);
  return {
    corners: [...back, ...front],
    cap: capLoop,
    faces: [
      { fill: between(`${material}-front`, `${material}-${CAP_SIDE[axis]}`, 0.4), outline: hullOf([...back, ...front].map(project)) },
      ...walls.map(({ fill, edges }) => ({ fill, outline: wallTo(back, edges) })),
      ...(rims && length >= 2.5 * RIM ? walls.map(({ fill, edges }) => ({ fill: lifted(fill, RIM_LIGHT), outline: wallTo(rimmed, edges) })) : []),
      { fill: plain(material, CAP_SIDE[axis]), outline: front.map(project) },
    ],
  };
}

const towards = (p: Point3, q: Point3, share: number): Point3 => [p[0] + (q[0] - p[0]) * share, p[1] + (q[1] - p[1]) * share, p[2] + (q[2] - p[2]) * share];

type Wall = { fill: Fill; edges: number[] };

function wallsOf(axis: Axis, profile: Loop, material: Material, steps: number): Wall[] {
  const winding = Math.sign(areaOf(profile));
  const leans = profile.map((p, i) => {
    const next = profile[(i + 1) % profile.length];
    return leanOf(axis, (next[1] - p[1]) * winding, (p[0] - next[0]) * winding, steps);
  });
  const first = leans.findIndex((lean, i) => lean !== null && leans.at(i - 1) === null);
  const [towardFirst, towardSecond] = WALL_SIDES[axis];
  const runs: { lean: number; edges: number[] }[] = [];
  for (let k = 0; k < profile.length; k++) {
    const edge = (first + k) % profile.length;
    const lean = leans[edge];
    if (lean === null) break;
    if (runs.at(-1)?.lean !== lean) runs.push({ lean, edges: [edge] });
    for (const run of runs) run.edges.push((edge + 1) % profile.length);
  }
  return runs.map(({ lean, edges }) => ({ edges, fill: between(`${material}-${towardSecond}`, `${material}-${towardFirst}`, lean) }));
}

const UPRIGHT_STAYS_LIT = 1.35;
function leanOf(axis: Axis, u: number, v: number, steps: number): number | null {
  const facesAway = u + v <= 1e-6;
  if (facesAway) return null;
  const turned = Math.min(1, Math.max(0, Math.atan2(u, v) / (Math.PI / 2)));
  return Math.round((axis === "z" ? turned ** UPRIGHT_STAYS_LIT : turned) * steps) / steps;
}

const BALL_REACH = 2.6;
const ARC_STEPS = 18;
const GLINT: Loop = [
  [-0.42, 0.62],
  [-0.2, 0.74],
  [-0.3, 0.5],
  [-0.5, 0.36],
];

export function ballFaces(centre: Point3, radius: number, material: Material, { steps, rims }: Shading): Face[] {
  const [cx, cy] = project(centre);
  const reach = BALL_REACH * radius;
  function arc(from: number, to: number, squash = 1): Loop {
    return Array.from({ length: ARC_STEPS + 1 }, (_, i): Point => {
      const angle = ((from + ((to - from) * i) / ARC_STEPS) * Math.PI) / 180;
      return [cx - reach * squash * Math.cos(angle), cy - reach * Math.sin(angle)];
    });
  }
  const shadeEdge = (step: number): number => (steps > 1 ? -0.05 + (0.95 * step) / steps : 0.42);
  return [
    { fill: plain(material, "top"), outline: arc(0, 342) },
    ...Array.from({ length: steps }, (_, step) => ({
      fill: between(`${material}-top`, `${material}-side`, (step + 1) / steps),
      outline: [...arc(-90, 90), ...arc(90, -90, shadeEdge(step))],
    })),
    ...(rims ? [{ fill: lifted(plain(material, "top"), 0.06), outline: GLINT.map(([u, v]): Point => [cx - reach * u, cy - reach * v]) }] : []),
  ];
}
