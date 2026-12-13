import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyRequired, choiceNow, reviewEventOptions } from "./review-events.ts";

test("each way the reader's forge lets them submit is an option, in its order", () => {
  assert.deepEqual(
    reviewEventOptions(["COMMENT", "APPROVE", "REQUEST_CHANGES"]).map((option) => option.label),
    ["Comment", "Approve", "Request changes"],
  );
  assert.deepEqual(
    reviewEventOptions(["COMMENT", "APPROVE"]).map((option) => option.event),
    ["COMMENT", "APPROVE"],
  );
});

test("a new review needs a body only to go as a comment, which GitHub refuses without one", () => {
  assert.deepEqual(
    (["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const).map((event) => bodyRequired(event, false)),
    [true, false, false],
  );
});

test("a pending review goes as any event with no body, since its comments say it", () => {
  assert.deepEqual(
    (["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const).map((event) => bodyRequired(event, true)),
    [false, false, false],
  );
});

test("a choice stands while the forge allows it, and an approval only while its head is still the page's where approval names the head", () => {
  const all = ["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const;
  assert.deepEqual(choiceNow({ event: "APPROVE", at: "a" }, all, "a", true), { event: "APPROVE" });
  assert.deepEqual(choiceNow({ event: "APPROVE", at: "a" }, all, "b", true), { lost: "New commits were pushed since you chose Approve. Choose it again to approve them." });
  assert.deepEqual(choiceNow({ event: "APPROVE", at: "a" }, all, "b", false), { event: "APPROVE" }, "GitHub approves the PR as it is, as it always did");
  assert.deepEqual(choiceNow({ event: "COMMENT", at: "a" }, all, "b", true), { event: "COMMENT" });
  assert.deepEqual(choiceNow({ event: "REQUEST_CHANGES", at: "a" }, ["COMMENT", "APPROVE"], "a", true), { lost: "You can't submit as that any more. Choose again." }, "the forge stopped allowing it while the popover was open");
});
