import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionIdSchema } from "../../decision.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { noteIdSchema, visibleText } from "../note.ts";
import { pointerOf } from "./pointer.ts";

const asked = (question: string) =>
  pointerOf(
    "regional-manager",
    coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
    { id: decisionIdSchema.parse("d1"), issueId: issueIdSchema.parse("BBP-12"), question, askedAt: 40 * 60_000, askedBy: null },
    noteIdSchema.parse("reply-00000000-0000-4000-8000-000000000101"),
  );

test("a pointer names the issue as its link and the question's first sentence as its words, only Markdown's inline markers escaped, within what a push shows", () => {
  const pointer = asked("Use `main`, *release* or [both] at 09:00 if p95 < 200ms, <b>? It decides the branch.");
  assert.equal(
    pointer.summary,
    "I have a question for you on [BBP-12](/plugins/regional-manager/regional-managers/issue/6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10/BBP-12): Use \\`main\\`, \\*release\\* or \\[both\\] at 09:00 if p95 < 200ms, \\<b\\>?",
    "colons and a bare < stay as written",
  );
  assert.equal(visibleText(pointer.summary), "I have a question for you on BBP-12: Use `main`, *release* or [both] at 09:00 if p95 < 200ms, <b>?", "it reads as the question's words");
  assert.deepEqual([pointer.urgency, pointer.about, pointer.asks], ["now", { kind: "issue", issueId: "BBP-12" }, "d1"]);
  assert.equal(visibleText(asked(`${"word ".repeat(60)}end?`).summary).length, 180);
});
