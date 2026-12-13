import "../test-browser.ts";
import assert from "node:assert/strict";
import { createElement, createRef } from "react";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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

test("on GitLab, Approve chosen before new commits arrive must be chosen again, and nothing submits meanwhile", async () => {
  const submitted: unknown[] = [];
  const props = { target: { projectId: "proj_app", number: 5 }, repo: REPO, headSha: "a".repeat(40), focusAfter: createRef<HTMLElement>() };
  const view = renderSlot({ component: ReviewSubmit }, props, {
    experimental_rpcContract: prReviewsContract,
    rpc: { comments: async () => COMMENTS, submitReview: async (input: unknown) => void submitted.push(input) },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
  fireEvent.click(await screen.findByRole("radio", { name: /Approve/ }));

  view.lifecycle.rerender(createElement(ReviewSubmit, { ...props, headSha: "b".repeat(40) }));
  assert.equal((await screen.findByRole("alert")).textContent, "New commits were pushed since you chose Approve. Choose it again to approve them.");
  const submit = screen.getByRole("button", { name: "Submit review" });
  assert.equal(submit.getAttribute("aria-disabled"), "true");
  fireEvent.click(submit);
  assert.deepEqual(submitted, []);

  fireEvent.click(screen.getByRole("radio", { name: /Approve/ }));
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await waitFor(() => assert.equal(submitted.length, 1));
  assert.deepEqual(submitted[0], { projectId: "proj_app", number: 5, repo: REPO, reviewId: "drafts", event: "APPROVE", body: "", headSha: "b".repeat(40) });
});
