import assert from "node:assert/strict";
import { test } from "node:test";
import { idsOfDirective, messageMarkdown, noteIdSchema, parsedWritten, readingMinutes, type Written } from "./note.ts";

// A note as crew_reply takes it: a summary of one paragraph of at most 180 characters as a reader
// sees them, at most one picture shown open, and details of up to 20,000 characters, folded.

const ID = noteIdSchema.parse("reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");
const LINK = "/plugins/regional-manager/regional-managers/issue/6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10/BBP-14";
const note = (summary: string, more: Partial<Written> = {}): Written => ({ summary, visual: null, details: null, ...more });
const refusalOf = (written: Written): string | null => {
  const parsed = parsedWritten(written);
  return "refused" in parsed ? parsed.refused : null;
};

const ONE_PARAGRAPH = /^summary is one paragraph of plain words, links, bold and code\. Lists, headings, tables, diagrams and pages go in details; a picture goes in visual, or in details\.$/;
const ONE_PICTURE = /^visual is one picture and nothing else/;

const cases: [string, Written, RegExp | null][] = [
  ["a summary of 180 visible characters", note("a".repeat(180)), null],
  ["a summary of 181 visible characters names the count, the limit and the move", note("a".repeat(181)), /^summary shows 181 characters; the chat shows at most 180\. Keep the result and its main caveat, and move the rest into details\.$/],
  ["a summary of 180 visible characters whose source is longer, by a link's address", note(`[BBP-14](${LINK}) ${"b".repeat(173)}`), null],
  ["bold, code and a link count by what shows", note(`**${"c".repeat(170)}** \`ok\` [x](https://example.com/${"d".repeat(400)})`), null],
  ["a list", note("- one\n- two"), ONE_PARAGRAPH],
  ["a heading", note("# Status"), ONE_PARAGRAPH],
  ["an image", note("![the board](/tmp/board.png)"), ONE_PARAGRAPH],
  ["an image mid-sentence", note("Here: ![the board](/tmp/board.png) is the board."), ONE_PARAGRAPH],
  ["an image inside a link, as a build badge", note("[![Build status](badge.png)](https://example.com/build)"), ONE_PARAGRAPH],
  ["raw HTML", note("Status: <img src=x>"), ONE_PARAGRAPH],
  ["a table", note("| a | b |\n| - | - |\n| 1 | 2 |"), ONE_PARAGRAPH],
  ["two paragraphs", note("Yes.\n\nBut later."), ONE_PARAGRAPH],
  ["a fence", note("```mermaid\ngraph TD; a-->b\n```"), ONE_PARAGRAPH],
  ["a directive line", note("Here it is\n::inline-vis{file=\"a.html\"}"), ONE_PARAGRAPH],
  ["a Mermaid visual", note("Yes.", { visual: "```mermaid\ngraph TD; a-->b\n```" }), null],
  ["an inline-vis fence as the visual", note("Yes.", { visual: "```inline-vis\n<p>hi</p>\n```" }), null],
  ["an inline-vis file as the visual", note("Yes.", { visual: '::inline-vis{source="thread-storage" file="visuals/a.html"}' }), null],
  ["one image as the visual", note("Yes.", { visual: "![the board](/tmp/board.png)" }), null],
  ["two images as the visual", note("Yes.", { visual: "![a](/tmp/a.png)\n\n![b](/tmp/b.png)" }), ONE_PICTURE],
  ["words beside the picture", note("Yes.", { visual: "The board:\n\n![the board](/tmp/board.png)" }), ONE_PICTURE],
  ["a table as the visual", note("Yes.", { visual: "| a |\n| - |\n| 1 |" }), ONE_PICTURE],
  ["details of 20,000 characters, an image's link not counted", note("Yes.", { details: `${"e".repeat(19_990)}![chart](/${"f".repeat(500)}.png)` }), null],
  ["details of 20,001 characters", note("Yes.", { details: "e".repeat(20_001) }), /^details run 20001 characters; they take 20000\. Put a long report in a memory file or an inline-vis page, and link it\.$/],
];

for (const [label, written, refused] of cases) {
  test(`parsedWritten: ${label} is ${refused === null ? "accepted as written" : "refused"}`, () => {
    if (refused === null) assert.deepEqual(parsedWritten(written), written);
    else assert.match(refusalOf(written) ?? "", refused);
  });
}

test("parsedWritten names every problem at once, a line each", () => {
  assert.deepEqual(refusalOf(note("- a", { visual: "words", details: "g".repeat(20_001) }))?.split("\n").length, 3);
});

const markdownCases: [string, Written, string][] = [
  ["a summary alone is the message, with no directive", note("All green."), "All green."],
  ["details add the directive under the summary", note("All green.", { details: "## Why\nBecause." }), `All green.\n\n::rm-notes{ids="${ID}"}`],
  ["a visual adds it too", note("All green.", { visual: "![a](/tmp/a.png)" }), `All green.\n\n::rm-notes{ids="${ID}"}`],
];

for (const [label, written, markdown] of markdownCases) {
  test(`messageMarkdown: ${label}`, () => assert.equal(messageMarkdown(ID, written), markdown));
}

test("the directive's ids read back as the note's id, and nothing that isn't one", () => {
  assert.deepEqual(idsOfDirective(ID), [ID]);
  assert.deepEqual(idsOfDirective(`${ID}, nonsense,`), [ID]);
  assert.deepEqual(idsOfDirective(undefined), []);
});

const minutes: [string, string, number][] = [
  ["a line", "Short.", 1],
  ["460 words", "word ".repeat(460), 2],
  ["a link counts by its words", `${"word ".repeat(689)}[x](https://example.com/${"a/".repeat(500)})`, 3],
  ["460 one-word bullets", Array.from({ length: 460 }, (_, i) => `- w${i}`).join("\n"), 2],
  ["460 one-word table cells", `| a | b |\n| - | - |\n${Array.from({ length: 229 }, (_, i) => `| x${i} | y${i} |`).join("\n")}`, 2],
];

for (const [label, details, expected] of minutes) {
  test(`readingMinutes: ${label} reads in ${expected} min, at 230 words a minute`, () => assert.equal(readingMinutes(details), expected));
}
