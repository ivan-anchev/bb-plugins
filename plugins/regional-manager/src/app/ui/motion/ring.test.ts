import "../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, render } from "@testing-library/react";
import { createElement as h, useRef } from "react";

let reduce = false;
Object.assign(globalThis, { matchMedia: () => ({ get matches() { return reduce; }, addEventListener() {}, removeEventListener() {} }) });

let now = 0;
Object.defineProperty(performance, "now", { configurable: true, value: () => now });

let frames: FrameRequestCallback[] = [];
window.requestAnimationFrame = (callback) => frames.push(callback);
window.cancelAnimationFrame = () => {
  frames = [];
};

type Stroked = { from: number; to: number; red: number };
let stroked: Stroked[] = [];
const DEG = 180 / Math.PI;
const INK = 100;
type Drawn = Pick<CanvasRenderingContext2D, "setTransform" | "clearRect" | "beginPath" | "arc" | "stroke" | "fillRect" | "getImageData" | "lineWidth" | "lineCap" | "strokeStyle" | "fillStyle">;
let arc = { from: 0, to: 0 };
const context: Drawn = {
  setTransform() {},
  clearRect() {},
  beginPath() {},
  fillRect() {},
  arc(_x, _y, _r, start, end) {
    arc = { from: start * DEG + 90, to: end * DEG + 90 };
  },
  stroke() {
    stroked.push({ ...arc, red: Number(/^rgba\((\d+),/.exec(String(context.strokeStyle))?.[1]) });
  },
  getImageData: () => ({ data: new Uint8ClampedArray([INK, INK, INK, 255]), width: 1, height: 1, colorSpace: "srgb" }),
  lineWidth: 1,
  lineCap: "butt",
  strokeStyle: "",
  fillStyle: "",
};
Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => context });

const { useRing } = await import("./ring.ts");

function Ring() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useRing(canvas, 24);
  return h("canvas", { ref: canvas });
}

afterEach(() => {
  cleanup();
  reduce = false;
});

function mountedAt(ms: number): Stroked[] {
  now = ms;
  stroked = [];
  render(h(Ring));
  return stroked;
}

function frameAt(ms: number): Stroked[] {
  stroked = [];
  const frame = frames.shift() ?? assert.fail("the ring asked for no frame");
  act(() => frame(ms));
  return stroked;
}

const STILL = Array.from({ length: 8 }, (_, i) => ({ from: 45 * i - 10.95, to: 45 * i + 10.95, red: INK }));

const round = (dashes: readonly Stroked[]) => dashes.map((d) => ({ from: +d.from.toFixed(6), to: +d.to.toFixed(6), red: d.red }));

test("with Reduce motion the ring is eight even dashes, whatever the time, and asks for no frames", () => {
  reduce = true;
  for (const ms of [0, 1200, 1950, 3000, 4500]) {
    assert.deepEqual(round(mountedAt(ms)), STILL, `at ${ms} ms`);
    assert.deepEqual(frames, [], `at ${ms} ms`);
    cleanup();
  }
});

test("the run starts and ends on the still frame, and the 900 ms rest holds it", () => {
  for (const ms of [0, 3900, 4200, 4799]) {
    assert.deepEqual(round(mountedAt(ms)), STILL, `at ${ms} ms`);
    cleanup();
  }
});

test("mid-run, on the ring's clock, the dashes near the lead stretch, lean and lift; none past 60%", () => {
  assert.deepEqual(round(mountedAt(0)), STILL);
  const dashes = frameAt(1950);
  assert.equal(dashes.length, 8);
  const lengths = dashes.map((d) => d.to - d.from);
  assert.ok(Math.max(...lengths) > 21.9 * 1.5, `the longest stretches: ${Math.max(...lengths)}`);
  assert.ok(Math.min(...lengths) < 21.95, "the far side stays even");
  assert.ok(dashes.every((d) => d.red <= INK && d.red >= INK * 0.4), "no dash lifts past 60%");
  assert.ok(dashes.some((d) => d.red < INK * 0.7), "the lead's dashes lift past 30%");
  assert.equal(frames.length, 1, "it asks for the next frame");
});
