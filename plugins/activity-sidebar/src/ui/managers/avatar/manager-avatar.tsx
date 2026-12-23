// A regional manager's avatar: a square frame holding the picture the Regional Manager plugin drew of it;
// its blob in its hue, when that plugin sent no picture; or, while its look is unknown, a plain disc
// filling the frame. The row's text aligns to the frame, whatever is painted inside it. Both are still
// until the pointer enters their row or tile (use-following.ts): a picture then plays its gesture once
// (gesture.ts), and a blob follows the pointer.
import { BlobAvatar } from "blob-avatar";
import { useEffect, useRef, type CSSProperties } from "react";
import { AVATAR_SIZE, MANAGER_HUE_COLORS, type Avatar, type ManagerLook, type Picture, type Piece } from "../../../model/manager-look.ts";
import { playOnce } from "./gesture.ts";
import type { Following } from "./use-following.ts";

// why: blob-avatar 2.2.0 draws in a 200-unit box centred on 0, and none of its 21 shapes, in any of its
// 6 expressions, paints farther than 66.1 units from that centre (the cat's ears; the capsule reaches
// 64.4 across). Measured with getBBox, still; check again when blob-avatar changes. Scaling 2 × REACH
// units to the frame keeps every shape inside it, centred.
const REACH = 67;

// why: a white body on a light surface shows no edge; a hairline in the colour of the theme's input
// borders (--input, which reads on white where --border fades), hugging its outline, gives it one, as
// the Regional Manager plugin draws it. Each 0.5px shadow is one side; a blurred one would fade to nothing.
const EDGE = ["0.5px 0", "-0.5px 0", "0 0.5px", "0 -0.5px"].map((offset) => `drop-shadow(${offset} 0 var(--input))`).join(" ");

type Props = { look: Pick<ManagerLook, "avatar" | "picture"> | null; following: Following; size?: number };

/** why aria-hidden: the name beside it says who this is. `size`: the frame's side; a row's unless given (a tile's is larger, a card's smaller). */
export function ManagerAvatar({ look, following, size = AVATAR_SIZE }: Props) {
  const frame: CSSProperties = { width: size, height: size };
  if (look === null) return <span className="as-avatar as-avatar-plain" style={frame} aria-hidden />;
  return (
    <span className="as-avatar" style={frame} aria-hidden>
      {look.picture !== undefined ? <Robot picture={look.picture} visited={following === "on"} frame={size} /> : <Blob avatar={look.avatar} following={following} frame={size} />}
    </span>
  );
}

// ------------------------------------------------------------------ layer 2

function Robot({ picture: { size, paths, gestures }, visited, frame }: { picture: Picture; visited: boolean; frame: number }) {
  const svg = useRef<SVGSVGElement>(null);
  // why only `visited`: a visit plays one gesture, so a look read again under a resting pointer plays nothing.
  useEffect(() => {
    if (visited && svg.current !== null) playOnce(svg.current, gestures, frame);
  }, [visited]);
  return (
    <svg ref={svg} className="as-avatar-picture" viewBox={`0 0 ${size} ${size}`}>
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

/**
 * why paused: a still picture, as the Regional Manager plugin shows it, but while it follows the cursor
 * or eases home from it: blob-avatar holds a paused blob still, its gaze included.
 */
function Blob({ avatar, following, frame }: { avatar: Avatar; following: Following; frame: number }) {
  const box = (frame * 200) / (2 * REACH);
  const place: CSSProperties = { position: "absolute", left: (frame - box) / 2, top: (frame - box) / 2, filter: avatar.hue === "white" ? EDGE : undefined };
  return <BlobAvatar shape={avatar.shape} color={MANAGER_HUE_COLORS[avatar.hue]} expression={avatar.expression} animation="idle" paused={following === "off"} gaze={following === "on"} size={box} style={place} />;
}
