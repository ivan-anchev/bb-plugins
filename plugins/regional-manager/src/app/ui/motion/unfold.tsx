// A part of a card that opens and closes by height (unfold.css): an option's details, or a long text
// folded to its first lines. Shut, a disclosure is no height at all, and its content is inert, so
// neither focus nor a screen reader reaches what isn't shown, and focus it held as it shut goes where
// `onShutAroundFocus` puts it, never to the page; a fold shows its first `peek` pixels and stays
// readable. Its content mounts on first open and stays, so it opens again with nothing to draw anew,
// as a diagram in it. Its height eases between the two in every browser.
import "./unfold.css";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

/**
 * A fold: its shut height, and whether its content runs past it (its last line then fades out). A
 * disclosure: where focus goes when it shuts around it. why one or the other: a fold stays
 * readable shut, so focus can stay in it; a disclosure can't hold it.
 */
type UnfoldProps = { open: boolean; id?: string; children: ReactNode } & ({ peek: { px: number; cut: boolean }; onShutAroundFocus?: never } | { peek?: never; onShutAroundFocus: () => void });

export function Unfold({ open, id, peek, onShutAroundFocus, children }: UnfoldProps) {
  const opened = useOpenedOnce(open);
  const part = useRef<HTMLDivElement>(null);
  useEasedHeight(part, open, peek?.px ?? 0);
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

/**
 * Eases the part's height from where it stands to where `open` puts it: all of its content open, its
 * first `shutPx` shut (0 for a disclosure). why a Web Animation of max-height, measured, not a CSS
 * transition: height transitions to and from its content's size only through calc-size, which WebKit
 * lacks (Safari, bb's iOS app), and a height that changes at once moves a chat a whole fold in one
 * frame, as bb follows a fold growing at the chat's bottom (BBP-327). why from where it stands: a press
 * mid-way turns it back without a jump.
 */
function useEasedHeight(part: RefObject<HTMLDivElement | null>, open: boolean, shutPx: number): void {
  const shown = useRef(open);
  const motion = useRef<Motion | null>(null);
  // why a layout effect: it reads the new height and starts from the old one before the browser paints either.
  useLayoutEffect(() => {
    if (shown.current === open) return;
    shown.current = open;
    const element = part.current!;
    const full = element.scrollHeight;
    const shut = Math.min(full, shutPx);
    const from = motion.current?.playState === "running" ? element.getBoundingClientRect().height : open ? shut : full;
    motion.current?.cancel();
    motion.current = ease(element, from, open ? full : shut, open ? "opening" : "closing");
  }, [part, open, shutPx]);
}

// ------------------------------------------------------------------ layer 2

/** What the part keeps of its running animation: whether it still runs, and how to stop it. */
type Motion = Pick<Animation, "playState" | "cancel">;

/** Animates `element`'s max-height from `from` to `to` pixels, timed by unfold.css; nothing under Reduce motion, which zeroes its times. */
function ease(element: HTMLElement, from: number, to: number, way: "opening" | "closing"): Motion | null {
  const style = getComputedStyle(element);
  const duration = milliseconds(style.getPropertyValue(`--rmi-unfold-${way}`));
  if (duration === 0) return null;
  return element.animate([{ maxHeight: `${from}px` }, { maxHeight: `${to}px` }], { duration, easing: style.getPropertyValue("--rmi-unfold-easing").trim() });
}

/** A CSS time in milliseconds. why both units: bb's build minifies the stylesheet, and writes 240ms as .24s. */
function milliseconds(time: string): number {
  return parseFloat(time) * (time.trim().endsWith("ms") ? 1 : 1000);
}

const peekStyle = (px: number): CSSProperties & Record<"--rmi-peek", string> => ({ "--rmi-peek": `${px}px` });
