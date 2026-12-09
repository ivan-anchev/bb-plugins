import assert from "node:assert/strict";
import { test } from "node:test";
import { extractorSpecExamples } from "./fixtures/extractor-spec-examples.ts";
import { findQuickActionLine, quickActionRefusal } from "./quick-actions.ts";

const flagged = (body: string) => findQuickActionLine(body) !== null;

test("flags every example GitLab's extractor spec extracts a command or substitution from", () => {
  // The spec's 49 examples: 12 shared-example uses, 23 its and 14 table rows.
  assert.equal(extractorSpecExamples.length, 49);
  const extracting = extractorSpecExamples.filter((example) => example.extracts);
  assert.equal(extracting.length, 33);
  for (const example of extracting) {
    assert.ok(flagged(example.text), `extractor_spec.rb:${example.source.master} ${example.name}`);
  }
});

test("flags a slash line inside code blocks, quotes and HTML, which GitLab leaves alone, by design", () => {
  for (const example of extractorSpecExamples.filter((example) => example.name.startsWith("does not extract commands inside"))) {
    assert.ok(flagged(example.text), example.name);
  }
});

test("flags any slash word in column one, whatever its case, script or folding", () => {
  for (const body of [
    "/approve",
    "/APPROVE",
    "/aßign me",
    "/cloſe",
    "/approve\r\n",
    "\r/approve",
    "text\n/label ~x",
    "/shrug",
    "/unknown_future_command",
    "/due tomorrow",
    "/merge\t",
  ]) {
    assert.ok(flagged(body), JSON.stringify(body));
  }
});

test("leaves a line alone when GitLab's pattern can't match it", () => {
  for (const body of ["/usr/bin/env node", " /approve", "`/approve`", "/**", "/* c */", "// c", "a /approve", "/", "/ approve", "/api/v4/x", "/approvex/y"]) {
    assert.equal(findQuickActionLine(body), null, JSON.stringify(body));
  }
});

test("returns the first such line, numbered from 1 after GitLab drops every \\r", () => {
  assert.deepEqual(findQuickActionLine("Looks good.\r\n\r\n/approve\n/merge"), { number: 3, text: "/approve", slashWord: "/approve" });
  assert.deepEqual(findQuickActionLine("a\r\n\r/assign @joe"), { number: 2, text: "/assign @joe", slashWord: "/assign" });
});

test("the refusal names the line and quotes its slash word", () => {
  const line = findQuickActionLine("Nice.\n/aßign me");
  assert.ok(line);
  const refusal = quickActionRefusal(line);
  assert.equal(refusal.code, "invalid");
  assert.equal(
    refusal.message,
    'Line 2 starts with "/aßign", which GitLab runs as a quick action when it knows the command. Put a space before the slash, or wrap it in backticks.',
  );
});

test("flags 1,000 random identifier words in column one, followed by nothing, text, a tab or two spaces", () => {
  const random = seededRandom(0x5eed);
  const identifierChar = /^[\p{L}\p{N}_]$/u;
  // Draws from ASCII, the BMP and all of Unicode, so common letters and rare scripts both appear.
  const ranges = [0x7f, 0xffff, 0x10ffff];
  const randomChar = () => {
    for (;;) {
      const codePoint = Math.floor(random() * (ranges[Math.floor(random() * ranges.length)] + 1));
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const char = String.fromCodePoint(codePoint);
      if (identifierChar.test(char)) return char;
    }
  };
  for (let i = 0; i < 1_000; i++) {
    const word = Array.from({ length: 1 + Math.floor(random() * 20) }, randomChar).join("");
    for (const after of ["", " and some text", "\t", "  "]) {
      const line = `/${word}${after}`;
      assert.deepEqual(findQuickActionLine(`Before.\n${line}\nAfter.`), { number: 2, text: line, slashWord: `/${word}` }, JSON.stringify(line));
    }
  }
});

// mulberry32: a fixed seed keeps a failure reproducible.
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
