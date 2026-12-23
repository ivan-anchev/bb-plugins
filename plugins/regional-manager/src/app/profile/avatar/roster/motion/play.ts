import type { Playable } from "../../../../../model/profile/roster/motion/playable.ts";
import { reducedMotion } from "../../../../ui/motion/reduced-motion.ts";

export function playOnce(svg: SVGSVGElement, gestures: readonly Playable[], size: number): void {
  if (reducedMotion() || isPlaying(svg)) return;
  const gesture = gestures.find(({ smallestSize }) => size >= smallestSize);
  for (const { part, frames, ms, after } of gesture?.moves ?? []) {
    for (const node of svg.querySelectorAll(`[data-part="${part}"]`)) node.animate(frames, { duration: ms, delay: after });
  }
}

const isPlaying = (svg: SVGSVGElement): boolean => svg.getAnimations({ subtree: true }).length > 0;
