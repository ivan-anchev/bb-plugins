import "../../test-browser.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { cleanup, render } from "@testing-library/react";
import { createElement as h } from "react";

// A part that opens and closes by height, in a browser without calc-size (Safari, Firefox): shut,
// a disclosure is no height and a fold its first lines, also after it was opened; open, nothing
// bounds it. A shut part that kept its open height left an empty gap the size of what it hid
// under a chat note (BBP-313). jsdom lays nothing out, so each case reads the height the
// stylesheet allows the part, from jsdom's cascade.

const { Unfold } = await import("./unfold.tsx");

afterEach(cleanup);

/** unfold.css as a browser without calc-size reads it: every declaration using it dropped, and every @supports test of it false. */
const sheet = Object.assign(document.createElement("style"), { textContent: readFileSync(new URL("unfold.css", import.meta.url), "utf8") });
document.head.append(sheet);
dropCalcSize(sheet.sheet!);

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

// ------------------------------------------------------------------ layer 2

/** The most the stylesheet lets `part` stand, in pixels: the lower of a fixed height and max-height; Infinity when neither bounds it. */
function heightBound(part: Element): number {
  const { height, maxHeight } = getComputedStyle(part);
  return Math.min(Infinity, ...[height, maxHeight].filter((value) => /^\d+(\.\d+)?px$/u.test(value)).map(parseFloat));
}

/** Removes what a browser without calc-size never applies: @supports blocks testing it, and declarations using it. */
function dropCalcSize(rules: CSSStyleSheet | CSSGroupingRule): void {
  for (let index = rules.cssRules.length - 1; index >= 0; index--) {
    const rule = rules.cssRules[index]!;
    if (rule instanceof CSSSupportsRule && rule.conditionText.includes("calc-size")) rules.deleteRule(index);
    else if (rule instanceof CSSStyleRule) for (const property of [...rule.style]) if (rule.style.getPropertyValue(property).includes("calc-size")) rule.style.removeProperty(property);
  }
}
