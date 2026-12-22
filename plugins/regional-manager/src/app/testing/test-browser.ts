// Tests only: the app's components run as in bb's panel. A browser window, and its globals, for
// React's DOM renderer, which looks for them as it loads, so import this first; and .tsx modules,
// which node can't load itself, compiled as `bb plugin build` compiles them, and the stylesheets
// they bring, which bb's build bundles, as empty modules once each is checked to style only the
// plugin's own classes. Import a component
// dynamically, after this, since a static import is loaded before any module runs.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import ts from "typescript";

const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });

// why every name the window has and node lacks: components reach the browser through globals
// (window, document, localStorage, HTMLElement, getComputedStyle…), as they do in bb.
for (const name of Object.getOwnPropertyNames(window)) {
  if (name in globalThis) continue;
  Object.defineProperty(globalThis, name, { configurable: true, get: () => window[name as keyof typeof window] });
}
// why: node has its own Event and CustomEvent, which jsdom's dispatchEvent refuses; the Board's
// verification menu (Radix) makes its events with the global ones.
for (const name of ["Event", "CustomEvent"] as const) {
  Object.defineProperty(globalThis, name, { configurable: true, get: () => window[name] });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// why: jsdom lays nothing out, so it has no scrolling, and a range of text has no boxes; a test that
// asserts a scroll records its own, and layout is proven live, in bb's own browser.
window.Element.prototype.scrollIntoView = () => {};
// why: jsdom runs no Web Animations, so each one finishes as it starts; a test that asserts one records its own.
Object.defineProperty(window.Element.prototype, "animate", { configurable: true, value: () => ({ playState: "finished", cancel: () => {} }) });
// why: jsdom has no ResizeObserver, and lays nothing out, so nothing resizes; a test that resizes something plays its own.
Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
window.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
// why: renderSlot's query client is never cleared, so each query and mutation a test leaves behind
// keeps a five-minute garbage-collection timer that holds the file's process open. Query's timers are
// noted as they start, and once the file's tests are done, every one still waiting is cancelled. They
// run on node's own timers, taken here, so a test that mocks setTimeout can't start one on its mock
// clock and cancel another on it. Query is loaded in a hook, after this module: it decides as it
// loads whether it runs in a browser, and a static import here would load it before the window exists.
const queryTimers = new Set<NodeJS.Timeout>();
const clock = { setTimeout, clearTimeout, setInterval, clearInterval };
before(async () => {
  const { timeoutManager } = await import("@tanstack/react-query");
  timeoutManager.setTimeoutProvider<NodeJS.Timeout>({
    setTimeout: (callback, delay) => {
      const timer = clock.setTimeout(() => {
        queryTimers.delete(timer);
        callback();
      }, delay);
      queryTimers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer) queryTimers.delete(timer);
      clock.clearTimeout(timer);
    },
    setInterval: (callback, delay) => {
      const timer = clock.setInterval(callback, delay);
      queryTimers.add(timer);
      return timer;
    },
    clearInterval: (timer) => {
      if (timer) queryTimers.delete(timer);
      clock.clearInterval(timer);
    },
  });
});
after(() => {
  for (const timer of queryTimers) clock.clearTimeout(timer);
  queryTimers.clear();
});

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      assertScoped(fileURLToPath(url));
      return { format: "module", source: "", shortCircuit: true };
    }
    if (!url.endsWith(".tsx")) return nextLoad(url, context);
    const fileName = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

/**
 * Fails a stylesheet with a rule that names none of the plugin's `rmi-` classes, or an animation not
 * named `rmi-`. why: bb doesn't scope a plugin's stylesheet, so a bare selector styles bb's whole page
 * and every other plugin, and a bare animation name can take another's. A keyframe's stop (`from`,
 * `to`, `40%`) styles only its own animation.
 */
function assertScoped(fileName: string): void {
  const css = readFileSync(fileName, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap(([, prelude = ""]) => (prelude.trim().startsWith("@") ? [] : prelude.split(",").map((selector) => selector.trim())));
  const animations = [...css.matchAll(/@keyframes\s+([^\s{]+)/g)].map(([, name = ""]) => name);
  const bare = [...selectors.filter((selector) => !selector.includes(".rmi-") && !KEYFRAME_STOP.test(selector)), ...animations.filter((name) => !name.startsWith("rmi-"))];
  if (selectors.length === 0 || bare.length > 0) throw new Error(`${fileName} must style only the plugin's own \`rmi-\` classes; it has ${selectors.length === 0 ? "no rules read" : bare.join(", ")}.`);
}

const KEYFRAME_STOP = /^(from|to|\d+(\.\d+)?%)$/;
