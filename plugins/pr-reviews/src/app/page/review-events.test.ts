import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyRequired, reviewEventOptions } from "./review-events.ts";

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
