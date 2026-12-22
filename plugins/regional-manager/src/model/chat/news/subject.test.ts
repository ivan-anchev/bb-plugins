import assert from "node:assert/strict";
import { test } from "node:test";
import { issueIdSchema } from "../../issue/issue.ts";
import { parsedSubject, subjectKey, type Subject } from "./subject.ts";

// What news is about, as the manager writes it: an issue id in any case is that issue, in capitals;
// anything else is a short name, kept as written and compared with case set aside.

const BBP_12: Subject = { kind: "issue", issueId: issueIdSchema.parse("BBP-12") };

const CASES: [string, Subject][] = [
  ["BBP-12", BBP_12],
  ["bbp-12", BBP_12],
  ["  Bbp-12 ", BBP_12],
  ["the release", { kind: "words", words: "the release" }],
  ["PR #372", { kind: "words", words: "PR #372" }],
  ["ABCD-12", { kind: "words", words: "ABCD-12" }],
];

for (const [about, expected] of CASES) {
  test(`about ${JSON.stringify(about)}: ${expected.kind}`, () => {
    assert.deepEqual(parsedSubject(about), expected);
  });
}

test("subjects compare with case set aside", () => {
  const key = (about: string) => subjectKey(parsedSubject(about));
  assert.equal(key("bbp-12"), key("BBP-12"));
  assert.equal(key("The Release"), key("the release"));
  assert.notEqual(key("the release"), key("BBP-12"));
});
