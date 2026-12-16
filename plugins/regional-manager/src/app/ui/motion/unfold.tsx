// A part of a card that opens and closes by height (unfold.css): an option's details, or a long text
// folded to its first lines. Shut, a disclosure is no height at all, and its content is inert, so
// neither focus nor a screen reader reaches what isn't shown, and focus it held as it shut goes where
// `onShutAroundFocus` puts it, never to the page; a fold shows its first `peek` pixels and stays
// readable. Its content mounts on first open and stays, so it opens again with nothing to draw anew,
// as a diagram in it.
import "./unfold.css";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * A fold: its shut height, and whether its content runs past it (its last line then fades out). A
 * disclosure: where focus goes when it shuts around it. why one or the other: a fold stays
 * readable shut, so focus can stay in it; a disclosure can't hold it.
 */
type UnfoldProps = { open: boolean; id?: string; children: ReactNode } & ({ peek: { px: number; cut: boolean }; onShutAroundFocus?: never } | { peek?: never; onShutAroundFocus: () => void });

export function Unfold({ open, id, peek, onShutAroundFocus, children }: UnfoldProps) {
  const opened = useOpenedOnce(open);
  const part = useRef<HTMLDivElement>(null);
  // why a layout effect: the browser moves focus out of an inert part only as it next renders, so
  // until then focus is still in it, and goes on from there in one step.
  useLayoutEffect(() => {
    if (!open && onShutAroundFocus !== undefined && part.current?.contains(document.activeElement)) onShutAroundFocus();
  }, [open, onShutAroundFocus]);
  return (
    <div ref={part} id={id} className="rmi-unfold" data-open={open || undefined} data-peek={peek === undefined ? undefined : ""} data-cut={peek?.cut || undefined} style={peek === undefined ? undefined : peekStyle(peek.px)} inert={!open && peek === undefined}>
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
