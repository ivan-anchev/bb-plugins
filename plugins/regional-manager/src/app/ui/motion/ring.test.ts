import "../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, render } from "@testing-library/react";
import { createElement as h, useRef } from "react";

// The working ring as a canvas draws it: eight dashes, even and still at rest and with Reduce
// motion, stretched and lifted toward the lead mid-run. jsdom has no canvas, so the canvas's context
// records each dash it strokes; the clock is the page's, and each animation frame runs when the test
// calls it.

let reduce = false;
Object.assign(globalThis, { matchMedia: () => ({ get matches() { return reduce; }, addEventListener() {}, removeEventListener() {} }) });

let now = 0;
Object.defineProperty(performance, "now", { configurable: true, value: () => now });

/** The frames the ring asked for and hasn't been given yet. */
let frames: FrameRequestCallback[] = [];
window.requestAnimationFrame = (callback) => frames.push(callback);
window.cancelAnimationFrame = () => {
  frames = [];
};

/** Each dash stroked: its arc in degrees clockwise from 12 o'clock, and its ink's red, which a lift draws toward black. */
type Stroked = { from: number; to: number; red: number };
let stroked: Stroked[] = [];
const DEG = 180 / Math.PI;
/** The ink every ring here is drawn in: grey 100, which a dash's lift darkens toward 0. */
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
// why defineProperty: jsdom has no canvas, and the ring draws only through what Drawn names.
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

/** The dashes a ring draws as it mounts at `ms`. */
function mountedAt(ms: number): Stroked[] {
  now = ms;
  stroked = [];
  render(h(Ring));
  return stroked;
}

/** The dashes the ring's next animation frame draws, at `ms`. */
function frameAt(ms: number): Stroked[] {
  stroked = [];
  const frame = frames.shift() ?? assert.fail("the ring asked for no frame");
  act(() => frame(ms));
  return stroked;
}

/** Eight even dashes, 21.9° each, centred on the eighths from 12 o'clock, in the ink unlifted: Zeron's glyph exactly. */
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
