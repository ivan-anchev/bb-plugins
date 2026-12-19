import assert from "node:assert/strict";
import { test } from "node:test";
import { echoes, fallbackNote, idsInMessage, idsOfDirective, messageMarkdown, noteIdSchema, noteOfRefused, parsedWritten, readingMinutes, type Written } from "./note.ts";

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
  ["a summary of 181 visible characters names the count, the limit and the move", note("a".repeat(181)), /^summary shows 181 characters; the chat shows at most 180\. Aim for one sentence of about 100 characters: keep the result and its main caveat, and move the rest into details\.$/],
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
  ["a summary alone leads, its directive naming the note and drawing nothing", note("All green."), `All green.\n\n::rm-notes{ids="${ID}" only="summary"}`],
  ["details add the directive under the summary", note("All green.", { details: "## Why\nBecause." }), `All green.\n\n::rm-notes{ids="${ID}"}`],
  ["a visual adds it too", note("All green.", { visual: "![a](/tmp/a.png)" }), `All green.\n\n::rm-notes{ids="${ID}"}`],
];

for (const [label, written, markdown] of markdownCases) {
  test(`messageMarkdown: ${label}`, () => assert.equal(messageMarkdown(ID, written), markdown));
}

test("a message's notes read back from its Markdown: one note's, a batch's, and none from a line of the plugin's own", () => {
  const other = noteIdSchema.parse("reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b11");
  assert.deepEqual(idsInMessage(messageMarkdown(ID, note("All green."))), [ID]);
  assert.deepEqual(idsInMessage(messageMarkdown(ID, note("All green.", { details: "More." }))), [ID]);
  assert.deepEqual(idsInMessage(`BBP-9 needs you; BBP-12 merged.\n\n::rm-notes{ids="${ID},${other}"}`), [ID, other]);
  assert.deepEqual(idsInMessage("My work turn ended without a reply. The work thread has what it did."), []);
  assert.deepEqual(idsInMessage(`Quoting \`::rm-notes{ids="${ID}"}\` inline names nothing.`), []);
});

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

test("parsedWritten refuses a hard line break, and a summary over 2,000 characters as written, saying what to do", () => {
  assert.deepEqual(parsedWritten(note("Build passed.  \nDeploy pending.")), { refused: "summary breaks its line, and the chat shows it as one line. Join the lines, or move the rest into details." });
  assert.deepEqual(parsedWritten(note("a".repeat(2_001))), { refused: "summary runs 2,001 characters as written; it takes at most 2,000, links' addresses included, and the chat shows at most 180. Aim for one sentence of about 100 characters: keep the result and its main caveat, and move the rest into details." });
});

test("parsedWritten names crew_ask_user's context where crew_reply names its summary, with what to keep", () => {
  const refused = parsedWritten(note("a".repeat(400)), "context");
  assert.deepEqual(refused, { refused: "context shows 400 characters; the chat shows at most 180. Aim for one sentence of about 100 characters: keep why you ask, and move the rest into details." });
  assert.deepEqual(parsedWritten(note("- a"), "context"), { refused: "context is one paragraph of plain words, links, bold and code. Lists, headings, tables, diagrams, pictures and pages go in details." });
});

// The fallback: a user's turn that ended with no reply posts the manager's words as a note, its
// summary their lead sentence, all of them under Details. It writes no word of its own.

const NINE_HUNDRED = `BBP-12 merged and its agent is archived. ${"The release notes list each change, and the migration runs on deploy. ".repeat(13)}`.slice(0, 900);
const FILLER = "\n\nThe canary is starting, and the rollout follows it once its checks pass. ".repeat(4);
const LONG_URL = `https://example.com/${"reports/".repeat(60)}r`;
const fallbacks: [string, string, Written][] = [
  // A short answer: one that passes as a summary, its references inline, is posted exactly as written.
  ["one short sentence is the whole message, with no Details row", "BBP-5's review is next.", note("BBP-5's review is next.")],
  ["a short answer wrapped by hand is posted as written", "BBP-5's review\nis next.", note("BBP-5's review\nis next.")],
  ["a short answer keeps its link, bold and code", "**[BBP-12](/x/BBP-12)** merged with `npm test` green. Next up: BBP-14.", note("**[BBP-12](/x/BBP-12)** merged with `npm test` green. Next up: BBP-14.")],
  ["a short answer whose bold runs over its first sentence is posted whole", "This is **important. Update today.**", note("This is **important. Update today.**")],
  ["a reference link's definition is written inline: one short sentence, still a link, no Details row", "Read [the report][r].\n\n[r]: https://example.com/r", note("Read [the report](<https://example.com/r>).")],
  ["a reference link with a long address stays one linked sentence, with no Details row", `Read [the report][r].\n\n[r]: ${LONG_URL}`, note(`Read [the report](<${LONG_URL}>).`)],
  // Anything else: the first sentence a reader sees, as plain text, with all of the words under Details.
  ["900 characters: the first sentence, with all 900 under Details", NINE_HUNDRED, note("BBP-12 merged and its agent is archived.", { details: NINE_HUNDRED })],
  ["a bold first sentence leads as plain words", `**It passed.** Deploy tomorrow.${FILLER}`, note("It passed.", { details: `**It passed.** Deploy tomorrow.${FILLER}` })],
  ["a heading first: its words lead", "## Status\n\nAll green. Two left.", note("Status", { details: "## Status\n\nAll green. Two left." })],
  ["a quoted screenshot first shows no words, so the paragraph after it leads", "> ![](/tmp/shot.png)\n\nThe build passed. Two checks left.", note("The build passed.", { details: "> ![](/tmp/shot.png)\n\nThe build passed. Two checks left." })],
  ["an empty quote first shows no words", ">\n\nThe build passed.\n\n- one\n- two", note("The build passed.", { details: ">\n\nThe build passed.\n\n- one\n- two" })],
  ["a list alone: its first item's sentence", "- one\n- two", note("one", { details: "- one\n- two" })],
  ["a numbered list: the first item's sentence", "1. Ship it. Then tag.\n2. Release.", note("Ship it.", { details: "1. Ship it. Then tag.\n2. Release." })],
  ["a bullet leads, though a paragraph follows: the first sentence in document order", "- Deployment failed.\n\nRollback succeeded.", note("Deployment failed.", { details: "- Deployment failed.\n\nRollback succeeded." })],
  ["an indented code block: its text leads, and the block stays code under Details, its indent kept", "    npm test\n    npm run build", note("npm test npm run build", { details: "    npm test\n    npm run build" })],
  ["a first sentence past 180 characters as shown is cut to 180 with an ellipsis", "a".repeat(300), note(`${"a".repeat(179)}…`, { details: "a".repeat(300) })],
  ["a full-width full stop ends a sentence with no space after it", `第一轮测试通过。现在可以发布。${FILLER}`, note("第一轮测试通过。", { details: `第一轮测试通过。现在可以发布。${FILLER}` })],
  ["a hard line break ends the first sentence's line", "Build passed.  \nDeploy pending.", note("Build passed.", { details: "Build passed.  \nDeploy pending." })],
  ["words that start like a heading are escaped, so they draw as text", "- `# 12` is the tag\n- `# 13` next", note("\\# 12 is the tag", { details: "- `# 12` is the tag\n- `# 13` next" })],
  ["a bb directive alone is escaped to plain text above Details, which draws it", '::inline-vis{source="thread-storage" file="visuals/report.html"}', note('\\:\\:inline-vis{source="thread-storage" file="visuals/report.html"}', { details: '::inline-vis{source="thread-storage" file="visuals/report.html"}' })],
];

for (const [label, words, expected] of fallbacks) {
  test(`fallbackNote: ${label}`, () => {
    const made = fallbackNote(words);
    assert.deepEqual(made, expected);
    assert.equal("refused" in parsedWritten(made), false, "it shows as written: one paragraph of at most 180 characters");
  });
}

const refusedReplies: [string, Written, Written][] = [
  ["a summary refused for length: its first sentence, with the summary and details under Details", note(`BBP-14 can ship today. ${"b".repeat(200)}`, { details: "## Why\nThe flag." }), note("BBP-14 can ship today.", { details: `BBP-14 can ship today. ${"b".repeat(200)}\n\n## Why\nThe flag.` })],
  ["a summary refused for its list: its first item leads, and the visual folds too", note("- BBP-14 ships\n- BBP-15 waits", { visual: "words, not a picture" }), note("BBP-14 ships", { details: "- BBP-14 ships\n- BBP-15 waits\n\nwords, not a picture" })],
  ["a short summary whose image was refused: no Details row, since it is all of it", note("BBP-14 ships."), note("BBP-14 ships.")],
];

for (const [label, written, expected] of refusedReplies) {
  test(`noteOfRefused: ${label}`, () => assert.deepEqual(noteOfRefused(written), expected));
}

for (const [line, echoed] of [
  ["BBP-9 gave up; it needs your call.", true],
  ["**bbp-9** gave up — it needs your call", true],
  ["[BBP-9](/plugins/regional-manager/regional-managers/issue/x/BBP-9) gave up; it needs your call", true],
  ["BBP-9 gave up; BBP-14's CI is green.", false],
  // why its own case: a shorter line that is the summary's opening words can still name every update (BBP-294).
  ["BBP-9 gave up", false],
  ["BBP-9", false],
] as const) {
  test(`a line ${echoed ? "echoes" : "doesn't echo"} its note's summary: ${line}`, () => {
    assert.equal(echoes(line, "BBP-9 gave up; it needs your call."), echoed);
  });
}

// why symbols count: they change what a line says, though punctuation doesn't.
for (const [line, summary, echoed] of [
  ["C++ builds passed", "C builds passed", false],
  ["Latency < 5 ms", "Latency > 5 ms", false],
  ["CI: green.", "ci green", true],
] as const) {
  test(`"${line}" ${echoed ? "echoes" : "doesn't echo"} "${summary}"`, () => {
    assert.equal(echoes(line, summary), echoed);
  });
}

