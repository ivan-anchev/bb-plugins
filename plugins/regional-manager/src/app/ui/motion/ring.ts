// The working ring, copied from Activity Sidebar (src/ui/motion/ring.ts), since a plugin can't import
// another's: its dashes (ring-dashes.ts) at 30 frames a second, every ring on one clock so all stand at
// the same point of their run. Still with Reduce motion. One shared requestAnimationFrame clock draws
// every mounted canvas.
import { useLayoutEffect, type RefObject } from "react";
import { onReducedMotionChange, reducedMotion } from "./reduced-motion.ts";
import { PERIOD, ringDashes } from "./ring-dashes.ts";

const FRAME = 1000 / 30;
const DEG = Math.PI / 180;

/** Draws `canvas` as the ring, `size` px square, on the shared clock while it is mounted. */
export function useRing(canvas: RefObject<HTMLCanvasElement | null>, size: number): void {
  useLayoutEffect(() => {
    const el = canvas.current;
    if (el === null) return;
    const ring = { canvas: el, size };
    join(ring);
    return () => leave(ring);
  }, [canvas, size]);
}

// ------------------------------------------------------------------ layer 2: the one clock

type Ring = { canvas: HTMLCanvasElement; size: number };

const rings = new Set<Ring>();
let frame = 0;
let unlisten: (() => void) | null = null;

function join(ring: Ring): void {
  rings.add(ring);
  // why: right on its first paint, before the clock next ticks, in step with the rings already turning.
  draw(ring, phase(performance.now()), reducedMotion());
  unlisten ??= onReducedMotionChange(redrawAll);
  run();
}

function leave(ring: Ring): void {
  rings.delete(ring);
  if (rings.size > 0) return;
  // why: no ring mounted (no agent at work in the open tab): no clock.
  cancelAnimationFrame(frame);
  frame = 0;
  unlisten?.();
  unlisten = null;
}

function run(): void {
  if (frame === 0 && !reducedMotion()) frame = requestAnimationFrame(tick);
}

/** Reduce motion switched: every ring to its rest frame, or turning again. */
function redrawAll(): void {
  const still = reducedMotion();
  for (const ring of rings) draw(ring, phase(performance.now()), still);
  run();
}

let lastFrame = -1;

function tick(now: number): void {
  if (reducedMotion()) {
    frame = 0;
    return;
  }
  // why: 30 frames a second whatever the display's rate, each one the same instant for every ring.
  const at = Math.floor(now / FRAME);
  if (at !== lastFrame) {
    lastFrame = at;
    for (const ring of rings) draw(ring, phase(at * FRAME), false);
  }
  frame = requestAnimationFrame(tick);
}

function phase(now: number): number {
  return now % PERIOD;
}

/**
 * Device-pixel sharp; ink from the canvas's own CSS `color` (its state's hue), read each frame so a theme
 * switch reaches a turning ring. A stretched dash leans `lift` toward white on a light ink (a dark theme's),
 * toward black on a dark one.
 */
function draw({ canvas, size }: Ring, ms: number, still: boolean): void {
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== size * dpr) {
    canvas.width = size * dpr;
    canvas.height = size * dpr;
  }
  const ctx = canvas.getContext("2d");
  // why: a 2d context is null only when the canvas already holds another kind; this one never does.
  if (ctx === null) return;
  const ink = inkOf(getComputedStyle(canvas).color);
  const toward = 0.2126 * ink.r + 0.7152 * ink.g + 0.0722 * ink.b > 127.5 ? 255 : 0;
  const u = size / 24;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  ctx.lineWidth = 2 * u;
  ctx.lineCap = "round";
  for (const dash of ringDashes(ms, still)) {
    const mix = (c: number) => Math.round(c + (toward - c) * dash.lift);
    ctx.strokeStyle = `rgba(${mix(ink.r)},${mix(ink.g)},${mix(ink.b)},${ink.a})`;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 10 * u, (dash.from - 90) * DEG, (dash.to - 90) * DEG);
    ctx.stroke();
  }
}

type Ink = { r: number; g: number; b: number; a: number };
const inks = new Map<string, Ink>();
let probe: CanvasRenderingContext2D | null = null;

/** A CSS colour in any syntax (a theme's oklch too) as sRGB bytes: painted on one pixel and read back. */
function inkOf(color: string): Ink {
  const known = inks.get(color);
  if (known !== undefined) return known;
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (probe === null) throw new Error("regional-manager: no 2d canvas to read the ring's ink");
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  const ink = { r, g, b, a: a / 255 };
  inks.set(color, ink);
  return ink;
}
