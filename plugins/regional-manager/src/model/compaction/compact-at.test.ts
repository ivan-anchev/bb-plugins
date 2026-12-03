import assert from "node:assert/strict";
import { test } from "node:test";
import { compactAtTokens } from "./compact-at.ts";

test("a percent is that share of the model's window, rounded to a whole token", () => {
  assert.equal(compactAtTokens({ kind: "percent", percent: 30 }, 1_000_000), 300_000);
  assert.equal(compactAtTokens({ kind: "percent", percent: 35 }, 258_401), 90_440);
  assert.equal(compactAtTokens({ kind: "percent", percent: 22.5 }, 258_400), 58_140);
});

test("a percent with the window unknown is 400,000 tokens, whatever the percent", () => {
  assert.equal(compactAtTokens({ kind: "percent", percent: 30 }, null), 400_000);
  assert.equal(compactAtTokens({ kind: "percent", percent: 75 }, null), 400_000);
});

test("no threshold set is 40% of the window, or 400,000 tokens with the window unknown", () => {
  assert.equal(compactAtTokens(null, 258_400), 103_360);
  assert.equal(compactAtTokens(null, 1_000_000), 400_000);
  assert.equal(compactAtTokens(null, null), 400_000);
});

test("a token count is kept as set, with the window unknown or smaller than it", () => {
  assert.equal(compactAtTokens({ kind: "tokens", tokens: 120_000 }, null), 120_000);
  assert.equal(compactAtTokens({ kind: "tokens", tokens: 600_000 }, 258_400), 600_000);
});
