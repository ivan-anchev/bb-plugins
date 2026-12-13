// Tests only: the app's components run as in bb's panel. A browser window, and its globals, for
// React's DOM renderer, which looks for them as it loads, so import this first; and .tsx modules,
// which node can't load itself, compiled as `bb plugin build` compiles them. Import a component
// dynamically, after this, since a static import is loaded before any module runs.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { timeoutManager } from "@tanstack/query-core";
import { JSDOM } from "jsdom";
import ts from "typescript";

const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });

// why every name the window has and node lacks: components reach the browser through globals
// (window, document, HTMLElement…), as they do in bb.
for (const name of Object.getOwnPropertyNames(window)) {
  if (name in globalThis) continue;
  Object.defineProperty(globalThis, name, { configurable: true, get: () => window[name as keyof typeof window] });
}
// why the DOM's events over node's own: a component dispatches them on DOM nodes (Radix's popover
// does as it opens), and jsdom takes only its own.
for (const name of ["Event", "CustomEvent"] as const) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: window[name] });
}
// why: jsdom lays nothing out, so it has no ResizeObserver; components that measure what they draw
// (a fading title, a bot's folded body) observe it, and here it never changes size.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
// why the plugin's id: `bb plugin build` defines it for the portaled overlays' scope (portal-scope.ts).
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __BB_PLUGIN_ID__: "pr-reviews" });

// why: the SDK's query cache keeps a finished read 5 minutes before collecting it; in a test that timer
// would hold the process open after the last test, so it doesn't count as work left.
timeoutManager.setTimeoutProvider({
  setTimeout: (callback, delay) => setTimeout(callback, delay).unref(),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: (callback, delay) => setInterval(callback, delay).unref(),
  clearInterval: (id) => clearInterval(id),
});

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".tsx")) return nextLoad(url, context);
    const fileName = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName,
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
