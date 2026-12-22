import "./unfold.css";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

type UnfoldProps = { open: boolean; id?: string; children: ReactNode } & ({ peek: { px: number; cut: boolean }; onShutAroundFocus?: never } | { peek?: never; onShutAroundFocus: () => void });

export function Unfold({ open, id, peek, onShutAroundFocus, children }: UnfoldProps) {
  const opened = useOpenedOnce(open);
  const part = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEasedHeight(part, body, open, peek?.px ?? 0);
  useLayoutEffect(() => {
    if (!open && onShutAroundFocus !== undefined && part.current?.contains(document.activeElement)) onShutAroundFocus();
  }, [open, onShutAroundFocus]);
  return (
    <div ref={part} id={id} className="rmi-unfold" data-open={open || undefined} data-peek={peek === undefined ? undefined : ""} data-cut={peek?.cut || undefined} style={peek === undefined ? undefined : peekStyle(peek.px)} inert={!open && peek === undefined}>
      <div ref={body} className="rmi-unfold-body">{(opened || peek !== undefined) && children}</div>
    </div>
  );
}

function useOpenedOnce(open: boolean): boolean {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open;
}

function useEasedHeight(part: RefObject<HTMLDivElement | null>, body: RefObject<HTMLDivElement | null>, open: boolean, shutPx: number): void {
  const shown = useRef(open);
  const motion = useRef<Motion | null>(null);
  useLayoutEffect(() => {
    if (shown.current === open) return;
    shown.current = open;
    const element = part.current!;
    const full = element.scrollHeight;
    const shut = Math.min(full, shutPx);
    motion.current = open ? easeBetween(element, motion.current, shut, full, "opening") : easeBetween(element, motion.current, full, shut, "closing");
  }, [part, open, shutPx]);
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

type Motion = { to: number; animation: Pick<Animation, "playState" | "cancel"> };

type Content = { width: number; full: number };

const isRunning = (motion: Motion | null): motion is Motion => motion?.animation.playState === "running";

function grewOrShrank(motion: Motion | null, was: Content, now: Content): boolean {
  if (isRunning(motion)) return now.full !== motion.to;
  return now.width === was.width && now.full !== was.full;
}

function easeBetween(element: HTMLElement, current: Motion | null, restingAt: number, to: number, way: "opening" | "closing"): Motion | null {
  const from = isRunning(current) ? element.getBoundingClientRect().height : restingAt;
  current?.animation.cancel();
  const animation = ease(element, from, to, way);
  return animation === null ? null : { to, animation };
}

function ease(element: HTMLElement, from: number, to: number, way: "opening" | "closing"): Animation | null {
  const style = getComputedStyle(element);
  const duration = milliseconds(style.getPropertyValue(`--rmi-unfold-${way}`));
  if (duration === 0) return null;
  return element.animate([{ maxHeight: `${from}px` }, { maxHeight: `${to}px` }], { duration, easing: style.getPropertyValue("--rmi-unfold-easing").trim() });
}

function milliseconds(time: string): number {
  return parseFloat(time) * (time.trim().endsWith("ms") ? 1 : 1000);
}

const peekStyle = (px: number): CSSProperties & Record<"--rmi-peek", string> => ({ "--rmi-peek": `${px}px` });
