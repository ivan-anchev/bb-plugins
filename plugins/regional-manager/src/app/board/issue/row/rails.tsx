import "./rails.css";

export type RailShape = { line: number; trunk: number; tip: number };

type RailsProps = {
  shape: RailShape;
  reach: number;
  last: boolean;
};

export function Rails({ shape: { line, trunk, tip }, reach, last }: RailsProps) {
  const mid = line / 2;
  let d = `M${trunk} ${-reach}V${mid - BEND}A${BEND} ${BEND} 0 0 0 ${trunk + BEND} ${mid}H${tip}`;
  if (!last) d += `M${trunk} ${mid - BEND}V${line}`;
  return (
    <svg className="rmi-rails" width={tip + 1} height={line} aria-hidden>
      <path d={d} />
    </svg>
  );
}

const BEND = 4;
