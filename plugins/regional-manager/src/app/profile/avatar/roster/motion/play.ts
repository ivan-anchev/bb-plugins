import { reducedMotion } from "../../../../ui/motion/reduced-motion.ts";
import type { Fit } from "../../../../../model/profile/roster/drawing.ts";
import { glow, type Gesture, type Pose, type Target } from "../../../../../model/profile/roster/motion/gesture.ts";

const LAMPS_ONLY = [glow()];

export function playOnce(svg: SVGSVGElement, { smallestSize, moves }: Gesture, { size, fit }: { size: number; fit: Fit }): void {
  if (reducedMotion() || isPlaying(svg)) return;
  for (const { target, pose, ms, after, sway } of size >= smallestSize ? moves : LAMPS_ONLY) {
    const frames = outAndHome(pose(fit), sway);
    for (const node of nodesOf(svg, target)) node.animate(frames, { duration: ms, delay: after });
  }
}

const isPlaying = (svg: SVGSVGElement): boolean => svg.getAnimations({ subtree: true }).length > 0;

const nodesOf = (svg: SVGSVGElement, target: Target): Iterable<Element> => (target === "whole" ? [svg] : svg.querySelectorAll(`[data-part="${target}"]`));

const LEAVE = "cubic-bezier(.215,.61,.355,1)";
const RETURN = "cubic-bezier(.645,.045,.355,1)";

const outAndHome = (pose: Pose, sway: number): Keyframe[] =>
  sway > 0
    ? [{ ...pose(0), easing: LEAVE }, { ...pose(1), offset: 0.3, easing: RETURN }, { ...pose(-sway), offset: 0.68, easing: RETURN }, pose(0)]
    : [{ ...pose(0), easing: LEAVE }, { ...pose(1), offset: 0.4, easing: RETURN }, pose(0)];
