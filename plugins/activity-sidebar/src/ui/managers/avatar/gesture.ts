// A robot's hover gesture, played as the Regional Manager plugin's own pages play it: that plugin sends
// the keyframes with the picture (model/manager-look.ts), and this only starts them.
import type { Gesture } from "../../../model/manager-look.ts";

/**
 * Plays the gesture for a picture drawn `size` wide, once: it eases back to rest by itself, the pointer
 * still there or gone, and a visit while it plays starts nothing. Nothing to play leaves the picture still.
 */
export function playOnce(svg: SVGSVGElement, gestures: readonly Gesture[], size: number): void {
  const gesture = gestures.find(({ smallestSize }) => size >= smallestSize);
  if (gesture === undefined || isPlaying(svg)) return;
  for (const { part, frames, ms, after } of gesture.moves) {
    for (const node of svg.querySelectorAll(`[data-part="${part}"]`)) node.animate(frames, { duration: ms, delay: after });
  }
}

const isPlaying = (svg: SVGSVGElement): boolean => svg.getAnimations({ subtree: true }).length > 0;
