import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const SKILLS = join(import.meta.dirname, "..", "skills");

// why: bb skips a skill whose front matter it can't read, and configure() then fails on selecting
// it, so every thread loses its tools. Each field is one plain YAML line: ": " or " #" inside one
// ends it early, and bb refuses a description past 1,024 characters.
test("every skill's name and description are plain one-line YAML that bb reads, the description within 1,024 characters", () => {
  for (const skill of readdirSync(SKILLS)) {
    const text = readFileSync(join(SKILLS, skill, "SKILL.md"), "utf8");
    for (const field of ["name", "description"]) {
      const value = new RegExp(`^${field}: (.*)$`, "m").exec(text)?.[1];
      assert.ok(value !== undefined && !value.includes(": ") && !value.includes(" #"), `${skill}: ${field} is not one plain YAML line`);
    }
    assert.equal(/^name: (.*)$/m.exec(text)?.[1], skill);
    const description = /^description: (.*)$/m.exec(text)?.[1] ?? "";
    assert.ok(description.length <= 1024, `${skill}: the description has ${description.length} characters`);
  }
});

const GH = /\bgh\b/;
const GLAB = /\bglab\b/;
// A pull request named any way a skill names one, or the CLI that reaches it.
const CHANGE_REQUEST = /pull requests?|\bPRs?\b|\bCLI\b/;

// why: a GitLab project's agents, verifiers and managers read these skills too, and a line that
// sends them to gh alone for a pull request would have them reach a merge request with the wrong CLI.
test("no skill line names `gh` as the way to reach a pull request without naming `glab` beside it", () => {
  for (const skill of readdirSync(SKILLS)) {
    const lines = readFileSync(join(SKILLS, skill, "SKILL.md"), "utf8").split("\n");
    for (const [i, line] of lines.entries()) {
      if (GH.test(line) && CHANGE_REQUEST.test(line)) assert.match(line, GLAB, `${skill}/SKILL.md:${i + 1} names gh for a pull request without glab`);
    }
  }
});

// The part of a skill under one heading, its lines joined, so a rule wrapped across lines still reads as one.
function section(skill: string, heading: string): string {
  const text = readFileSync(join(SKILLS, skill, "SKILL.md"), "utf8");
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `${skill} has no ${heading}`);
  const end = text.indexOf("\n## ", start + heading.length + 2);
  return text.slice(start, end < 0 ? undefined : end).replace(/\s+/g, " ");
}

// why: the user decides a question from its context and its options' details, and the agent started
// afterwards builds from the chosen option's details. A manager writes them only as its playbook says,
// and the crew-board skill tells the user, and a manager asked how, what to expect.
const QUESTION_RULES = [
  ["the question kept to the decision", /question to the decision itself/],
  ["why and what's at stake in context", /why (?:you|it) asks?, what's at stake and what (?:you|it) recommends?, and why, in `context`/],
  ["details for every real choice", /every real choice details/],
  ["a one-line first sentence", /first sentence states the option in one line/],
  ["what gets built, cost and improvement", /what gets built, its cost \(S, M or L, and the risk\) and what it improves/],
  ["no restating the question or another option", /restate the question or another option/],
  ["everything from the record", /from the record/],
  ["a table only for the same columns", /table only when the options compare on the same columns/],
  ["one mermaid diagram per option", /one mermaid diagram per option, on the option it explains/],
  ["quadrantChart and flowchart, no gantt", /`quadrantChart` for value against cost.*`flowchart LR` for a sequence.*[Nn]ever a gantt/],
  ["a quadrant chart sized in frontmatter", /`chartWidth` up to 460, `chartHeight` up to 300 and its label font sizes at 12/],
  ["frozen once asked", /frozen once asked/],
] as const;

// Where each skill tells how a question is asked.
const ASKING = [["regional-manager", "## Asking the user"], ["crew-board", "## Decisions"]] as const;

test("the manager's playbook and the crew-board skill hold the rules for writing a question, its context and its options' details", () => {
  for (const [skill, heading] of ASKING) {
    const text = section(skill, heading);
    for (const [rule, pattern] of QUESTION_RULES) assert.match(text, pattern, `${skill} ${heading} lacks the rule on ${rule}`);
  }
});

// why: a manager that knows how to show an image gives the user each UI direction to see, and one
// that knows the limits never has its question refused for an image it couldn't know was wrong.
const IMAGE_RULES = [
  ["an image written as Markdown with an absolute path", /`!\[what it shows\]\(\/absolute\/path\.png\)`/],
  ["its types and size", /PNG, JPEG, WebP or GIF of up to 10 MB in (?:your|its) environment or thread storage/],
  ["at most 6 per question", /at most 6 in one question/],
  ["copied in as asked", /copies each in as (?:you ask|it asks), so (?:it|the image) shows as asked even once the file is gone/],
  ["what refuses the whole question", /[Aa] missing file, another type, a larger file, a web address,? (?:or )?a data: URI.*refuses the whole question, naming the image/],
  ["what issue_read gives", /`issue_read` and (?:your|the) agents (?:get each image as|name an image by) its alt text and file name/],
] as const;

test("the manager's playbook and the crew-board skill tell how a question shows an image, and that context, details and images are each optional", () => {
  for (const [skill, heading] of ASKING) {
    const text = section(skill, heading);
    for (const [rule, pattern] of IMAGE_RULES) assert.match(text, pattern, `${skill} ${heading} lacks the rule on ${rule}`);
    assert.match(text, /Context, details and images are each optional/, `${skill} ${heading} doesn't say each part is optional`);
    assert.match(text, /plain label, or as `\{ "label"(?:: …)? \}` alone, has nothing to open, and (?:you answer|the user\s+answers) with it at one press/, `${skill} ${heading} doesn't say a label alone answers at one press`);
  }
});
