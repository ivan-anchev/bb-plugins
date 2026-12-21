import "../../test-browser.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { cleanup, render } from "@testing-library/react";
import { createElement as h } from "react";

// A part that opens and closes by height: shut, a disclosure is no height and a fold its first
// lines, also after it was opened; open, nothing bounds it. A shut part that kept its open height
// left an empty gap the size of what it hid under a chat note (BBP-313). Between the two its height
// eases, in every browser, from where it stands: a height that changed at once moved a chat a whole
// fold in one frame in WebKit (BBP-327). jsdom lays nothing out, so each case reads the height the
// stylesheet allows the part, from jsdom's cascade, and plays the part's content height itself.

const { Unfold } = await import("./unfold.tsx");

afterEach(cleanup);

document.head.append(Object.assign(document.createElement("style"), { textContent: readFileSync(new URL("unfold.css", import.meta.url), "utf8") }));

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

test("a disclosure opened, then shut, is no height again", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const view = render(disclosure(true));
  const part = view.container.querySelector(".rmi-unfold")!;
  assert.equal(heightBound(part), Infinity);
  view.rerender(disclosure(false));
  assert.equal(heightBound(part), 0);
});

test("a fold shows its first lines shut, before and after it was opened, and all of it open", () => {
  const fold = (open: boolean) => h(Unfold, { open, peek: { px: 160, cut: true }, children: h("p", null, "A long context.") });
  const view = render(fold(false));
  const part = view.container.querySelector(".rmi-unfold")!;
  assert.equal(heightBound(part), 160);
  view.rerender(fold(true));
  assert.equal(heightBound(part), Infinity);
  view.rerender(fold(false));
  assert.equal(heightBound(part), 160);
});

test("a disclosure eases open from no height to all of its content, and shut again, each from where the last one ended", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const view = render(disclosure(false));
  const motion = played(view.container.querySelector(".rmi-unfold")!, { contentPx: 300 });

  view.rerender(disclosure(true));
  motion.finish();
  view.rerender(disclosure(false));

  assert.deepEqual(motion.runs, [
    { from: "0px", to: "300px", duration: 240, easing: EASE_OUT, cancelled: false },
    { from: "300px", to: "0px", duration: 180, easing: EASE_OUT, cancelled: false },
  ]);
});

test("pressed again mid-way, a disclosure turns back from the height it stands at, never from its end", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const view = render(disclosure(false));
  const motion = played(view.container.querySelector(".rmi-unfold")!, { contentPx: 300, standingPx: 120 });

  view.rerender(disclosure(true));
  view.rerender(disclosure(false));

  assert.deepEqual(motion.runs, [
    { from: "0px", to: "300px", duration: 240, easing: EASE_OUT, cancelled: true },
    { from: "120px", to: "0px", duration: 180, easing: EASE_OUT, cancelled: false },
  ]);
});

test("times written in seconds, as bb's build minifies the stylesheet, time it the same", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const view = render(disclosure(false));
  const part = view.container.querySelector<HTMLElement>(".rmi-unfold")!;
  part.style.setProperty("--rmi-unfold-opening", ".24s");
  part.style.setProperty("--rmi-unfold-closing", ".18s");
  const motion = played(part, { contentPx: 300 });

  view.rerender(disclosure(true));
  motion.finish();
  view.rerender(disclosure(false));

  assert.deepEqual(
    motion.runs.map(({ duration }) => duration),
    [240, 180],
  );
});

test("a fold eases between its first lines and all of it", () => {
  const fold = (open: boolean) => h(Unfold, { open, peek: { px: 160, cut: true }, children: h("p", null, "A long context.") });
  const view = render(fold(false));
  const motion = played(view.container.querySelector(".rmi-unfold")!, { contentPx: 400 });

  view.rerender(fold(true));
  motion.finish();
  view.rerender(fold(false));

  assert.deepEqual(
    motion.runs.map(({ from, to }) => [from, to]),
    [
      ["160px", "400px"],
      ["400px", "160px"],
    ],
  );
});

test("a part drawn open or shut, or drawn again as it was, eases nothing", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const view = render(disclosure(true));
  const motion = played(view.container.querySelector(".rmi-unfold")!, { contentPx: 300 });

  view.rerender(disclosure(true));

  assert.deepEqual(motion.runs, []);
});

// ------------------------------------------------------------------ layer 2

/** The most the stylesheet lets `part` stand, in pixels: the lower of a fixed height and max-height; Infinity when neither bounds it. */
function heightBound(part: Element): number {
  const { height, maxHeight } = getComputedStyle(part);
  return Math.min(Infinity, ...[height, maxHeight].filter((value) => /^\d+(\.\d+)?px$/u.test(value)).map(parseFloat));
}

/** One animation the part started: its max-height from and to, its timing, and whether a later press stopped it. */
type Run = { from: string; to: string; duration: number; easing: string; cancelled: boolean };

/**
 * Plays the browser under `part`: its content `contentPx` tall, and `standingPx` the height it stands
 * at while an animation runs. Records each animation the part starts, running until `finish` or a
 * later press cancels it.
 */
function played(part: Element, { contentPx, standingPx = 0 }: { contentPx: number; standingPx?: number }) {
  const runs: Run[] = [];
  let finished = 0;
  Object.defineProperty(part, "scrollHeight", { configurable: true, value: contentPx });
  part.getBoundingClientRect = () => DOMRect.fromRect({ height: standingPx });
  Object.defineProperty(part, "animate", {
    configurable: true,
    value: ([from, to]: Keyframe[], { duration, easing }: KeyframeAnimationOptions) => {
      const run: Run = { from: String(from?.maxHeight), to: String(to?.maxHeight), duration: Number(duration), easing: String(easing), cancelled: false };
      const index = runs.push(run);
      return {
        get playState() {
          return run.cancelled ? "idle" : index <= finished ? "finished" : "running";
        },
        // why only while it runs: cancelling a finished animation changes nothing a reader sees.
        cancel: () => void (run.cancelled ||= index > finished),
      };
    },
  });
  return { runs, finish: () => void (finished = runs.length) };
}
