import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import ts from "typescript";

const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });

for (const name of Object.getOwnPropertyNames(window)) {
  if (name in globalThis) continue;
  Object.defineProperty(globalThis, name, { configurable: true, get: () => window[name as keyof typeof window] });
}
for (const name of ["Event", "CustomEvent"] as const) {
  Object.defineProperty(globalThis, name, { configurable: true, get: () => window[name] });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
window.Element.prototype.scrollIntoView = () => {};
Object.defineProperty(window.Element.prototype, "animate", { configurable: true, value: () => ({ playState: "finished", cancel: () => {} }) });
Object.assign(globalThis, { ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
Object.assign(globalThis, {
  IntersectionObserver: class {
    #notify: (entries: Pick<IntersectionObserverEntry, "target" | "isIntersecting">[]) => void;
    #pending = new Map<Element, NodeJS.Timeout>();
    constructor(notify: (entries: Pick<IntersectionObserverEntry, "target" | "isIntersecting">[]) => void) {
      this.#notify = notify;
    }
    observe(target: Element) {
      this.#pending.set(
        target,
        setTimeout(() => {
          this.#pending.delete(target);
          this.#notify([{ target, isIntersecting: true }]);
        }),
      );
    }
    unobserve(target: Element) {
      clearTimeout(this.#pending.get(target));
      this.#pending.delete(target);
    }
    disconnect() {
      for (const target of this.#pending.keys()) this.unobserve(target);
    }
    takeRecords() {
      return [];
    }
  },
});
window.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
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

function assertScoped(fileName: string): void {
  const css = readFileSync(fileName, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap(([, prelude = ""]) => (prelude.trim().startsWith("@") ? [] : prelude.split(",").map((selector) => selector.trim())));
  const animations = [...css.matchAll(/@keyframes\s+([^\s{]+)/g)].map(([, name = ""]) => name);
  const bare = [...selectors.filter((selector) => !selector.includes(".rmi-") && !KEYFRAME_STOP.test(selector)), ...animations.filter((name) => !name.startsWith("rmi-"))];
  if (selectors.length === 0 || bare.length > 0) throw new Error(`${fileName} must style only the plugin's own \`rmi-\` classes; it has ${selectors.length === 0 ? "no rules read" : bare.join(", ")}.`);
}

const KEYFRAME_STOP = /^(from|to|\d+(\.\d+)?%)$/;
