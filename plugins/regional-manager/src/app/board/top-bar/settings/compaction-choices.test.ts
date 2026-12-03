import assert from "node:assert/strict";
import { test } from "node:test";
import { compactionChoices, parseCustom } from "./compaction-choices.ts";

// The Compaction submenu's rows and words for a threshold and a window, and a typed Custom value.

const CODEX_WINDOW = 258_400;

const rows = (choices: ReturnType<typeof compactionChoices>) => choices.presets.map(({ label, aside, compactAt }) => ({ label, aside, compactAt }));

test("with the window known, six presets as a percent, each beside the tokens it comes to; the default reads Default (40%) and sets null", () => {
  const choices = compactionChoices(null, CODEX_WINDOW);
  assert.deepEqual(rows(choices), [
    { label: "20%", aside: "52k", compactAt: { kind: "percent", percent: 20 } },
    { label: "30%", aside: "78k", compactAt: { kind: "percent", percent: 30 } },
    { label: "Default (40%)", aside: "103k", compactAt: null },
    { label: "50%", aside: "129k", compactAt: { kind: "percent", percent: 50 } },
    { label: "60%", aside: "155k", compactAt: { kind: "percent", percent: 60 } },
    { label: "75%", aside: "194k", compactAt: { kind: "percent", percent: 75 } },
  ]);
  assert.equal(choices.chosen?.label, "Default (40%)");
  assert.equal(choices.custom, null);
  assert.equal(choices.value, "Default (40%)");
  assert.equal(choices.pastWindow, null);
});

test("with the window unknown, the presets are tokens with nothing beside them, the default 400k", () => {
  const choices = compactionChoices(null, null);
  assert.deepEqual(rows(choices), [
    { label: "200k", aside: "", compactAt: { kind: "tokens", tokens: 200_000 } },
    { label: "300k", aside: "", compactAt: { kind: "tokens", tokens: 300_000 } },
    { label: "Default (400k)", aside: "", compactAt: null },
    { label: "500k", aside: "", compactAt: { kind: "tokens", tokens: 500_000 } },
    { label: "600k", aside: "", compactAt: { kind: "tokens", tokens: 600_000 } },
    { label: "750k", aside: "", compactAt: { kind: "tokens", tokens: 750_000 } },
  ]);
  assert.equal(choices.value, "Default (400k)");
  assert.equal(compactionChoices({ kind: "tokens", tokens: 300_000 }, null).chosen?.label, "300k");
});

test("a preset set is the one chosen, a stored 40% the default's row, and the Settings menu names it", () => {
  assert.equal(compactionChoices({ kind: "percent", percent: 30 }, CODEX_WINDOW).value, "30%");
  assert.equal(compactionChoices({ kind: "percent", percent: 40 }, CODEX_WINDOW).chosen?.label, "Default (40%)");
});

test("any other value is Custom, named with it, beside the other unit; the Settings menu names the value alone", () => {
  const percent = compactionChoices({ kind: "percent", percent: 55 }, CODEX_WINDOW);
  assert.equal(percent.chosen, null);
  assert.deepEqual(percent.custom, { label: "Custom (55%)", aside: "142k", draft: "55%" });
  assert.equal(percent.value, "55%");

  assert.deepEqual(compactionChoices({ kind: "tokens", tokens: 120_000 }, CODEX_WINDOW).custom, { label: "Custom (120k)", aside: "46%", draft: "120k" });
  assert.deepEqual(compactionChoices({ kind: "tokens", tokens: 1_250_000 }, null).custom, { label: "Custom (1.25M)", aside: "", draft: "1250k" });
  assert.deepEqual(compactionChoices({ kind: "tokens", tokens: 300_000 }, CODEX_WINDOW).custom, { label: "Custom (300k)", aside: "116%", draft: "300k" });
});

test("Custom's field starts from the exact value, not the rounded label, so confirming it unedited sets the same value", () => {
  const exact = compactionChoices({ kind: "tokens", tokens: CODEX_WINDOW }, CODEX_WINDOW).custom;
  assert.equal(exact?.label, "Custom (258k)");
  assert.equal(exact?.draft, "258.4k");
  for (const [compactAt, window] of [
    [{ kind: "tokens", tokens: CODEX_WINDOW }, CODEX_WINDOW],
    [{ kind: "tokens", tokens: 123_456 }, CODEX_WINDOW],
    [{ kind: "tokens", tokens: 258_401 }, null],
    [{ kind: "percent", percent: 22.5 }, CODEX_WINDOW],
  ] as const) {
    const draft = compactionChoices(compactAt, window).custom?.draft ?? assert.fail("a custom value");
    assert.deepEqual(parseCustom(draft, window), { compactAt }, draft);
  }
});

test("tokens at or past the model's window warn; below it, or with the window unknown, nothing does", () => {
  const warning = "258k is at or past this model's 258k context window, so the manager would never compact.";
  assert.equal(compactionChoices({ kind: "tokens", tokens: CODEX_WINDOW }, CODEX_WINDOW).pastWindow, warning);
  assert.equal(compactionChoices({ kind: "tokens", tokens: 300_000 }, CODEX_WINDOW).pastWindow, "300k is at or past this model's 258k context window, so the manager would never compact.");
  assert.equal(compactionChoices({ kind: "tokens", tokens: CODEX_WINDOW - 1 }, CODEX_WINDOW).pastWindow, null);
  assert.equal(compactionChoices({ kind: "tokens", tokens: 900_000 }, null).pastWindow, null);
});

test("a typed value with the window known: a bare number or one with % is a percent, k or m tokens; 40% is the default", () => {
  assert.deepEqual(parseCustom("55", CODEX_WINDOW), { compactAt: { kind: "percent", percent: 55 } });
  assert.deepEqual(parseCustom(" 22.5% ", CODEX_WINDOW), { compactAt: { kind: "percent", percent: 22.5 } });
  assert.deepEqual(parseCustom("300k", CODEX_WINDOW), { compactAt: { kind: "tokens", tokens: 300_000 } });
  assert.deepEqual(parseCustom("1.2M", CODEX_WINDOW), { compactAt: { kind: "tokens", tokens: 1_200_000 } });
  assert.deepEqual(parseCustom("40", CODEX_WINDOW), { compactAt: null });
});

test("a typed value with the window unknown is tokens: a bare number under 1,000 in thousands, as the rows read; 400k is the default", () => {
  assert.deepEqual(parseCustom("450", null), { compactAt: { kind: "tokens", tokens: 450_000 } });
  assert.deepEqual(parseCustom("450,000", null), { compactAt: { kind: "tokens", tokens: 450_000 } });
  assert.deepEqual(parseCustom("400k", null), { compactAt: null });
});

test("a typed value that can't be set says why, in the server's bounds", () => {
  assert.deepEqual(parseCustom("5", CODEX_WINDOW), { refusal: "5% can't be set: compact at 10% to 90% of the context window." });
  assert.deepEqual(parseCustom("10k", CODEX_WINDOW), { refusal: "10,000 tokens can't be set: compact at 50,000 tokens or more." });
  assert.deepEqual(parseCustom("lots", CODEX_WINDOW), { refusal: "Type a percent, as 55, or tokens, as 300k." });
  assert.deepEqual(parseCustom("", null), { refusal: "Type tokens, as 300k." });
  assert.deepEqual(parseCustom("55%", null), { refusal: "With the window unknown, type tokens, as 300k." });
});
