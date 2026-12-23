import { useCallback, useMemo } from "react";
import type { Avatar } from "../../../../model/profile/avatar.ts";
import { movingPictureOf, type Piece } from "../../../../model/profile/roster/picture.ts";
import { ROSTER } from "../../../../model/profile/roster/roster.ts";
import { playOnce } from "./motion/play.ts";
import { onVisit } from "./motion/visit.ts";

type RosterMarkProps = Pick<Avatar, "shape" | "hue"> & { size: number };

export function RosterMark({ shape, hue, size }: RosterMarkProps) {
  const { paths, gestures } = useMemo(() => movingPictureOf({ shape, hue }, size), [shape, hue, size]);
  const playsWhenVisited = useCallback(
    (svg: SVGSVGElement | null) => (svg === null ? undefined : onVisit(svg, () => playOnce(svg, gestures, size))),
    [gestures, size],
  );
  return (
    <svg ref={playsWhenVisited} aria-hidden width={size} height={size} viewBox={`0 0 ${size} ${size}`} overflow="visible" data-mark={ROSTER[shape].name} className="shrink-0">
      <Pieces pieces={paths} />
    </svg>
  );
}

const Pieces = ({ pieces }: { pieces: readonly Piece[] }) => pieces.map((piece, i) => <Drawn key={i} piece={piece} />);

function Drawn({ piece }: { piece: Piece }) {
  if ("part" in piece) {
    return (
      <g data-part={piece.part} opacity={piece.opacity}>
        <Pieces pieces={piece.paths} />
      </g>
    );
  }
  const { fill, d, outline } = piece;
  return <path fill={fill} stroke={outline === undefined ? undefined : fill} strokeWidth={outline} d={d} />;
}
