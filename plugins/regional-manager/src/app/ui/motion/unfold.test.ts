import "../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { cleanup, render } from "@testing-library/react";
import { createElement as h } from "react";

const { Unfold } = await import("./unfold.tsx");

afterEach(() => {
  cleanup();
  browser.restore();
});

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
  const motion = browser.play({ contentPx: 300 });
  const view = render(disclosure(false));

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
  const motion = browser.play({ contentPx: 300, standingPx: 120 });
  const view = render(disclosure(false));

  view.rerender(disclosure(true));
  view.rerender(disclosure(false));

  assert.deepEqual(motion.runs, [
    { from: "0px", to: "300px", duration: 240, easing: EASE_OUT, cancelled: true },
    { from: "120px", to: "0px", duration: 180, easing: EASE_OUT, cancelled: false },
  ]);
});

test("content that grows as a disclosure opens, as an image loading, eases on from where it stands to all of it", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const motion = browser.play({ contentPx: 300, standingPx: 120 });
  const view = render(disclosure(false));

  view.rerender(disclosure(true));
  motion.resize(700);

  assert.deepEqual(motion.runs, [
    { from: "0px", to: "300px", duration: 240, easing: EASE_OUT, cancelled: true },
    { from: "120px", to: "700px", duration: 240, easing: EASE_OUT, cancelled: false },
  ]);
});

test("content that grows once a disclosure stands open eases too, from the height it stood at", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const motion = browser.play({ contentPx: 300 });
  const view = render(disclosure(false));

  view.rerender(disclosure(true));
  motion.finish();
  motion.resize(700);

  assert.deepEqual(
    motion.runs.map(({ from, to, cancelled }) => [from, to, cancelled]),
    [
      ["0px", "300px", false],
      ["300px", "700px", false],
    ],
  );
});

test("content that reflows to a new width once a disclosure stands open, or grows as it shuts, eases nothing more", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const motion = browser.play({ contentPx: 300, standingPx: 120 });
  const view = render(disclosure(false));

  view.rerender(disclosure(true));
  motion.finish();
  motion.resize(500, { widthPx: 320 });
  view.rerender(disclosure(false));
  motion.resize(700);

  assert.deepEqual(
    motion.runs.map(({ from, to }) => [from, to]),
    [
      ["0px", "300px"],
      ["500px", "0px"],
    ],
  );
});

test("times written in seconds, as bb's build minifies the stylesheet, time it the same", () => {
  const disclosure = (open: boolean) => h(Unfold, { open, onShutAroundFocus: () => {}, children: h("p", null, "The details.") });
  const motion = browser.play({ contentPx: 300 });
  const view = render(disclosure(false));
  const part = view.container.querySelector<HTMLElement>(".rmi-unfold")!;
  part.style.setProperty("--rmi-unfold-opening", ".24s");
  part.style.setProperty("--rmi-unfold-closing", ".18s");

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
  const motion = browser.play({ contentPx: 400 });
  const view = render(fold(false));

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
  const motion = browser.play({ contentPx: 300 });

  for (const open of [true, false]) {
    const view = render(disclosure(open));
    view.rerender(disclosure(open));
    view.unmount();
  }

  assert.deepEqual(motion.runs, []);
});

function heightBound(part: Element): number {
  const { height, maxHeight } = getComputedStyle(part);
  return Math.min(Infinity, ...[height, maxHeight].filter((value) => /^\d+(\.\d+)?px$/u.test(value)).map(parseFloat));
}

type Run = { from: string; to: string; duration: number; easing: string; cancelled: boolean };

const browser = (() => {
  const restores: (() => void)[] = [];
  const replace = (object: object, name: string, descriptor: PropertyDescriptor) => {
    const own = Object.getOwnPropertyDescriptor(object, name);
    Object.defineProperty(object, name, { configurable: true, ...descriptor });
    restores.push(() => (own === undefined ? Reflect.deleteProperty(object, name) : Object.defineProperty(object, name, own)));
  };
  return {
    play({ contentPx, standingPx = 0 }: { contentPx: number; standingPx?: number }) {
      const runs: Run[] = [];
      const observers: (() => void)[] = [];
      let finished = 0;
      let content = contentPx;
      let width = 600;
      const running = () => runs.some((run, index) => !run.cancelled && index >= finished);
      replace(HTMLElement.prototype, "scrollHeight", { get: () => content });
      replace(HTMLElement.prototype, "getBoundingClientRect", {
        value(this: HTMLElement) {
          return DOMRect.fromRect({ height: running() ? standingPx : Math.min(content, heightBound(this)) });
        },
      });
      replace(HTMLElement.prototype, "animate", {
        value: ([from, to]: Keyframe[], { duration, easing }: KeyframeAnimationOptions) => {
          const run: Run = { from: String(from?.maxHeight), to: String(to?.maxHeight), duration: Number(duration), easing: String(easing), cancelled: false };
          const index = runs.push(run);
          return {
            get playState() {
              return run.cancelled ? "idle" : index <= finished ? "finished" : "running";
            },
            cancel: () => void (run.cancelled ||= index > finished),
          };
        },
      });
      replace(globalThis, "ResizeObserver", {
        value: class {
          #notify: () => void;
          constructor(notify: (entries: Pick<ResizeObserverEntry, "contentRect">[]) => void) {
            this.#notify = () => notify([{ contentRect: DOMRect.fromRect({ width, height: content }) }]);
          }
          observe() {
            observers.push(this.#notify);
            this.#notify();
          }
          disconnect() {
            observers.splice(observers.indexOf(this.#notify), 1);
          }
        },
        writable: true,
      });
      return {
        runs,
        finish: () => void (finished = runs.length),
        resize: (px: number, { widthPx = width } = {}) => {
          content = px;
          width = widthPx;
          for (const notify of observers) notify();
        },
      };
    },
    restore() {
      for (const restore of restores.splice(0).reverse()) restore();
    },
  };
})();
