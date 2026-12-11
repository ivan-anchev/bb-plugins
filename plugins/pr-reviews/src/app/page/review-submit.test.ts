import "../test-browser.ts";
import assert from "node:assert/strict";
import { createRef } from "react";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import type { ForgeComment } from "../../comments/thread-schema.ts";
import type { PrComments } from "../../comments/timeline-schema.ts";
import { prReviewsContract } from "../../contract.ts";
import { repoSchema } from "../../forge/repo.ts";

// Finish review counts every comment in the reader's pending review: GitLab's drafts on the
// conversation as well as those in threads.
const { ReviewSubmit } = await import("./review-submit.tsx");

afterEach(cleanup);

const REPO = repoSchema.parse("gitlab:gitlab.com/group/app");
const URL = "https://gitlab.com/group/app/-/merge_requests/5";
const draft = (id: number): ForgeComment => ({ id, url: URL, author: { login: "ivan.anchev23", bot: false }, body: `Draft ${id}`, createdAt: null, pending: true });

const COMMENTS: PrComments = {
  threads: [{ id: "draft_1", path: "cart.js", resolvedBy: null, outdated: false, subject: { kind: "file" }, comments: [draft(1)] }],
  timeline: [{ kind: "comment", id: "draft_2", comment: draft(2) }],
  changedPaths: ["cart.js"],
  viewer: { author: false, pendingReviewId: "drafts", events: ["COMMENT", "APPROVE"] },
};

test("a draft on the conversation counts as a pending comment, beside one in a thread", async () => {
  renderSlot(
    { component: ReviewSubmit },
    { target: { projectId: "proj_app", number: 5 }, repo: REPO, headSha: "a".repeat(40), focusAfter: createRef<HTMLElement>() },
    { experimental_rpcContract: prReviewsContract, rpc: { comments: async () => COMMENTS } },
  );
  assert.ok(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
});
