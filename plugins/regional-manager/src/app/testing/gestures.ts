import "./test-browser.ts";

export type Moved = { mark: string; part: string; properties: string[] };

let reduced = false;
let moved: Moved[] = [];
const running = new Set<SVGSVGElement>();

Object.assign(globalThis, { matchMedia: () => ({ get matches() { return reduced; }, addEventListener() {}, removeEventListener() {} }) });
Object.defineProperty(Element.prototype, "animate", {
  configurable: true,
  value(this: SVGElement, frames: Keyframe[]) {
    const svg = this instanceof SVGSVGElement ? this : this.ownerSVGElement;
    if (svg === null) throw new Error("an avatar's gesture moved something outside its mark");
    running.add(svg);
    moved.push({ mark: svg.dataset.mark ?? "", part: this.dataset.part ?? "whole", properties: [...new Set(frames.flatMap((frame) => Object.keys(frame)))].filter((key) => !TIMING.has(key)).sort() });
  },
});
Object.defineProperty(Element.prototype, "getAnimations", {
  configurable: true,
  value(this: SVGSVGElement) {
    return running.has(this) ? [{}] : [];
  },
});
const TIMING = new Set(["easing", "offset"]);

export const gestures = {
  taken(): Moved[] {
    const taken = moved;
    moved = [];
    return taken;
  },
  finish: () => running.clear(),
  reduceMotion(on: boolean) {
    reduced = on;
  },
  reset() {
    moved = [];
    running.clear();
    reduced = false;
  },
};
