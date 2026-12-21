// A part of a card that opens and closes by height (unfold.css): an option's details, or a long text
// folded to its first lines. Shut, a disclosure is no height at all, and its content is inert, so
// neither focus nor a screen reader reaches what isn't shown, and focus it held as it shut goes where
// `onShutAroundFocus` puts it, never to the page; a fold shows its first `peek` pixels and stays
// readable. Its content mounts on first open and stays, so it opens again with nothing to draw anew,
// as a diagram in it. Its height eases between the two in every browser.
import "./unfold.css";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

/**
 * A fold: its shut height, and whether its content runs past it (its last line then fades out). A
 * disclosure: where focus goes when it shuts around it. why one or the other: a fold stays
 * readable shut, so focus can stay in it; a disclosure can't hold it.
 */
type UnfoldProps = { open: boolean; id?: string; children: ReactNode } & ({ peek: { px: number; cut: boolean }; onShutAroundFocus?: never } | { peek?: never; onShutAroundFocus: () => void });

export function Unfold({ open, id, peek, onShutAroundFocus, children }: UnfoldProps) {
  const opened = useOpenedOnce(open);
  const part = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEasedHeight(part, body, open, peek?.px ?? 0);
  // why a layout effect: the browser moves focus out of an inert part only as it next renders, so
  // until then focus is still in it, and goes on from there in one step.
  useLayoutEffect(() => {
    if (!open && onShutAroundFocus !== undefined && part.current?.contains(document.activeElement)) onShutAroundFocus();
  }, [open, onShutAroundFocus]);
  return (
    <div ref={part} id={id} className="rmi-unfold" data-open={open || undefined} data-peek={peek === undefined ? undefined : ""} data-cut={peek?.cut || undefined} style={peek === undefined ? undefined : peekStyle(peek.px)} inert={!open && peek === undefined}>
      <div ref={body} className="rmi-unfold-body">{(opened || peek !== undefined) && children}</div>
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
 * first `shutPx` shut (0 for a disclosure); and, open, on to all of its content whenever that grows
 * or shrinks, as an image in it loads. why a Web Animation of max-height, measured, not a CSS
 * transition: height transitions to and from its content's size only through calc-size, which WebKit
 * lacks (Safari, bb's iOS app), and a height that changes at once moves a chat a whole fold in one
 * frame, as bb follows a fold growing at the chat's bottom (BBP-327). why from where it stands: a
 * press mid-way, or content that grows mid-way, turns it without a jump.
 */
function useEasedHeight(part: RefObject<HTMLDivElement | null>, body: RefObject<HTMLDivElement | null>, open: boolean, shutPx: number): void {
  const shown = useRef(open);
  const motion = useRef<Motion | null>(null);
  // why a layout effect: it reads the new height and starts from the old one before the browser paints either.
  useLayoutEffect(() => {
    if (shown.current === open) return;
    shown.current = open;
    const element = part.current!;
    const full = element.scrollHeight;
    const shut = Math.min(full, shutPx);
    motion.current = open ? easeBetween(element, motion.current, shut, full, "opening") : easeBetween(element, motion.current, full, shut, "closing");
  }, [part, open, shutPx]);
  // why the body: the part's max-height clips it mid-way, so only the body shows content that grew past it.
  useEffect(() => {
    let seen: Content = { width: 0, full: 0 };
    const resizes = new ResizeObserver(([entry]) => {
      const was = seen;
      seen = { width: entry!.contentRect.width, full: part.current!.scrollHeight };
      if (shown.current && grewOrShrank(motion.current, was, seen)) motion.current = easeBetween(part.current!, motion.current, was.full, seen.full, "opening");
    });
    resizes.observe(body.current!);
    return () => resizes.disconnect();
  }, [part, body]);
}

// ------------------------------------------------------------------ layer 2

/** The part's height animation: the height it runs to, and the animation, to see whether it still runs and to stop it. */
type Motion = { to: number; animation: Pick<Animation, "playState" | "cancel"> };

/** The open part's content, as last seen: the body's width, and the content's height. */
type Content = { width: number; full: number };

const isRunning = (motion: Motion | null): motion is Motion => motion?.animation.playState === "running";

/**
 * Whether the open part's content now ends somewhere it isn't headed. Mid-way, anywhere but where it
 * runs to; at rest, a new height at the same width. why not a new width at rest: that is its text
 * reflowing as the window changes, which follows at once, as the page's text does.
 */
function grewOrShrank(motion: Motion | null, was: Content, now: Content): boolean {
  if (isRunning(motion)) return now.full !== motion.to;
  return now.width === was.width && now.full !== was.full;
}

/**
 * Starts the part's height towards `to`: from where it stands if `current` still runs, else from
 * `restingAt`, the height it stood at; and stops `current`. why measured before it stops: stopped, the
 * part stands at once where its style puts it. Nothing runs under Reduce motion.
 */
function easeBetween(element: HTMLElement, current: Motion | null, restingAt: number, to: number, way: "opening" | "closing"): Motion | null {
  const from = isRunning(current) ? element.getBoundingClientRect().height : restingAt;
  current?.animation.cancel();
  const animation = ease(element, from, to, way);
  return animation === null ? null : { to, animation };
}

/** Animates `element`'s max-height from `from` to `to` pixels, timed by unfold.css; nothing under Reduce motion, which zeroes its times. */
function ease(element: HTMLElement, from: number, to: number, way: "opening" | "closing"): Animation | null {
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
