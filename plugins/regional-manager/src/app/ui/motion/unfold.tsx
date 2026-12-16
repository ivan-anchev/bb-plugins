// A part of a card that opens and closes by height (unfold.css): an option's details, or a long text
// folded to its first lines. Shut, a disclosure is no height at all, and its content is inert, so
// neither focus nor a screen reader reaches what isn't shown; a fold shows its first `peek` pixels
// and stays readable. Its content mounts on first open and stays, so it opens again with nothing to
// draw anew, as a diagram in it.
import "./unfold.css";
import { useState, type CSSProperties, type ReactNode } from "react";

/** `peek`: a fold's shut height, and whether its content runs past it (its last line then fades out); none, a disclosure. */
type UnfoldProps = { open: boolean; id?: string; peek?: { px: number; cut: boolean }; children: ReactNode };

export function Unfold({ open, id, peek, children }: UnfoldProps) {
  const opened = useOpenedOnce(open);
  return (
    <div id={id} className="rmi-unfold" data-open={open || undefined} data-peek={peek === undefined ? undefined : ""} data-cut={peek?.cut || undefined} style={peek === undefined ? undefined : peekStyle(peek.px)} inert={!open && peek === undefined}>
      <div className="rmi-unfold-body">{(opened || peek !== undefined) && children}</div>
    </div>
  );
}

/** Whether the part has been open since it mounted. why state set while rendering: it only ever turns true, on the render that opens it. */
function useOpenedOnce(open: boolean): boolean {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open;
}

const peekStyle = (px: number): CSSProperties & Record<"--rmi-peek", string> => ({ "--rmi-peek": `${px}px` });
