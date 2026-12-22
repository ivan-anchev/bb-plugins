import { useCallback } from "react";
import type { Avatar } from "../../../../model/profile/avatar.ts";
import { paintIn, type Paint } from "../../../../model/profile/roster/colour/paint.ts";
import { drawingOf, type Group, type Layer, type Path, type Run } from "../../../../model/profile/roster/drawing.ts";
import { lifted, plain } from "../../../../model/profile/roster/iso/fill.ts";
import { playOnce } from "./motion/play.ts";
import { onVisit } from "./motion/visit.ts";
import { ROSTER } from "../../../../model/profile/roster/roster.ts";

type RosterMarkProps = Pick<Avatar, "shape" | "hue"> & { size: number };

export function RosterMark({ shape, hue, size }: RosterMarkProps) {
  const { name, plan, gesture } = ROSTER[shape];
  const { groups, fit } = drawingOf(plan, size);
  const paint = paintIn(hue);
  const playsWhenVisited = useCallback(
    (svg: SVGSVGElement | null) => (svg === null ? undefined : onVisit(svg, () => playOnce(svg, gesture, { size, fit }))),
    [gesture, size, fit],
  );
  return (
    <svg ref={playsWhenVisited} aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`} overflow="visible" data-mark={name} className="shrink-0">
      {groups.map((group, i) => (
        <PartGroup key={i} group={group} paint={paint} />
      ))}
    </svg>
  );
}

function PartGroup({ group: { part, layers }, paint }: { group: Group; paint: Paint }) {
  const drawn = layers.map((layer, i) => <LampLayer key={i} layer={layer} paint={paint} />);
  return part === null ? drawn : <g data-part={part}>{drawn}</g>;
}

function LampLayer({ layer: { lamp, runs }, paint }: { layer: Layer; paint: Paint }) {
  const drawn = runs.map((run, i) => <Paths key={i} run={run} paint={paint} />);
  return lamp ? <g data-part="lamp">{drawn}</g> : drawn;
}

function Paths({ run: { lit, paths }, paint }: { run: Run; paint: Paint }) {
  return (
    <>
      {paths.map(({ fill, d }, i) => (
        <path key={i} fill={paint(fill)} d={d} />
      ))}
      {lit && <Glow paths={paths} colour={paint(HOT)} />}
    </>
  );
}

const HOT = lifted(plain("lamp", "top"), 0.03);

const Glow = ({ paths, colour }: { paths: readonly Path[]; colour: string }) => <path data-part="glow" opacity={0} fill={colour} stroke={colour} strokeWidth={0.8} d={paths.map(({ d }) => d).join("")} />;
