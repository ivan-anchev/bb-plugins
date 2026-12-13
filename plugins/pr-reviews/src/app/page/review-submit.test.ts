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

const PROPS = { target: { projectId: "proj_app", number: 5 }, repo: REPO, headSha: "a".repeat(40), focusAfter: createRef<HTMLElement>() };

/** Comments with `ids` as the reader's drafts on the conversation, `events` the ways they may submit, and whether they wrote the MR. */
const withDrafts = (ids: readonly number[], events: PrComments["viewer"]["events"] = ["COMMENT", "APPROVE"], author = false): PrComments => ({
  threads: [],
  timeline: ids.map((id) => ({ kind: "comment", id: `draft_${id}`, comment: draft(id) })),
  changedPaths: ["cart.js"],
  viewer: { author, pendingReviewId: ids.length === 0 ? null : `drafts:${ids.join(",")}`, events },
});

test("a discard confirmed for one set of drafts deletes nothing once the comments read has another, until the reader confirms again", async () => {
  let comments = withDrafts([1, 2]);
  const discarded: unknown[] = [];
  const view = renderSlot({ component: ReviewSubmit }, PROPS, {
    experimental_rpcContract: prReviewsContract,
    rpc: { comments: async () => comments, discardReview: async (input: unknown) => void discarded.push(input) },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard review" }));
  assert.ok(screen.getByText("Discard all 2 pending comments?"));

  comments = withDrafts([3]);
  await view.behavior.experimental_invalidateRpc(null);
  await screen.findByRole("button", { name: "Finish review, 1 pending comment" });
  assert.equal(screen.queryByRole("button", { name: "Discard" }), null, "the confirmation of the drafts that went is gone");
  assert.deepEqual(discarded, []);

  fireEvent.click(screen.getByRole("button", { name: "Discard review" }));
  assert.ok(screen.getByText("Discard your pending comment?"));
  fireEvent.click(screen.getByRole("button", { name: "Discard" }));
  await waitFor(() => assert.equal(discarded.length, 1));
  assert.deepEqual(discarded[0], { projectId: "proj_app", number: 5, repo: REPO, reviewId: "drafts:3" });
});

for (const author of [false, true]) {
  test(`drafts published but the summary refused: once the read has no pending review, the popover keeps the unsent summary and the refusal (${author ? "the MR's author" : "a reviewer"})`, async () => {
    let comments = withDrafts([1, 2], ["COMMENT"], author);
    const refusal = "Your comments were published, but GitLab answered: Note can't be blank. Refresh to check whether your summary reached it.";
    const view = renderSlot({ component: ReviewSubmit }, PROPS, {
      experimental_rpcContract: prReviewsContract,
      rpc: { comments: async () => comments, submitReview: async () => ({ summaryRefusal: refusal }) },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Summary" }), { target: { value: "Ship it." } });
    fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
    assert.equal((await screen.findByRole("alert")).textContent, refusal);

    comments = withDrafts([], ["COMMENT"], author);
    await view.behavior.experimental_invalidateRpc(null);
    await screen.findByRole("button", { name: "Review" });
    assert.equal((screen.getByRole("textbox") as HTMLTextAreaElement).value, "Ship it.");
    assert.equal(screen.getByRole("alert").textContent, refusal);
  });
}

test("drafts published but the summary refused, with the comments read landing before the submission's answer: the summary and the refusal still stay", async () => {
  let comments = withDrafts([1, 2]);
  const refusal = "Your comments were published, but GitLab answered: Note can't be blank. Refresh to check whether your summary reached it.";
  let answer = (_submitted: { summaryRefusal: string }) => {};
  const view = renderSlot({ component: ReviewSubmit }, PROPS, {
    experimental_rpcContract: prReviewsContract,
    rpc: { comments: async () => comments, submitReview: () => new Promise((resolve) => (answer = resolve)) },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Summary" }), { target: { value: "Ship it." } });
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await screen.findByRole("button", { name: "Submitting…" });

  comments = withDrafts([]);
  await view.behavior.experimental_invalidateRpc(null);
  await screen.findByRole("button", { name: "Review" });
  answer({ summaryRefusal: refusal });
  assert.equal((await screen.findByRole("alert")).textContent, refusal);
  assert.equal((screen.getByRole("textbox") as HTMLTextAreaElement).value, "Ship it.");
});

const GITHUB = repoSchema.parse("owner/name");
const GITHUB_EVENTS = ["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const;
const githubComments = (pendingReviewId: string | null): PrComments => ({ ...withDrafts([]), viewer: { author: false, pendingReviewId, events: [...GITHUB_EVENTS] } });

/** On GitHub, opens Finish review on pending review PRR_1, chooses Approve and types a summary; `refuse`: GitHub refuses the submission. */
async function approveOnGitHub(refuse: boolean) {
  let comments = githubComments("PRR_1");
  const submitted: unknown[] = [];
  const view = renderSlot({ component: ReviewSubmit }, { ...PROPS, repo: GITHUB }, {
    experimental_rpcContract: prReviewsContract,
    rpc: {
      comments: async () => comments,
      submitReview: async (input: unknown) => {
        submitted.push(input);
        if (refuse) throw new Error("GitHub refused it: Could not resolve to a node with the global id of 'PRR_1'");
        return { summaryRefusal: null };
      },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 0 pending comments" }));
  fireEvent.click(screen.getByRole("radio", { name: /Approve/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Summary" }), { target: { value: "Looks good." } });
  // The reader finishes the pending review on github.com; the comments read then has none.
  const finishedElsewhere = async () => {
    comments = githubComments(null);
    await view.behavior.experimental_invalidateRpc(null);
  };
  return { submitted, finishedElsewhere };
}

/** Opens the form again and checks that it is a fresh one, which sends nothing of the old review. */
async function assertFreshForm(submitted: unknown[], before: number) {
  fireEvent.click(await screen.findByRole("button", { name: "Review" }));
  assert.equal((screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement).value, "");
  assert.equal((screen.getByRole("radio", { name: /Comment/ }) as HTMLInputElement).checked, true);
  assert.equal(screen.queryByRole("alert"), null);
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  assert.equal(submitted.length, before, "a new comment review needs its own body");
}

test("on GitHub, a pending review finished elsewhere starts the form afresh: its summary and Approve are never sent as a new review", async () => {
  const { submitted, finishedElsewhere } = await approveOnGitHub(false);
  await finishedElsewhere();
  await assertFreshForm(submitted, 0);
});

test("on GitHub, a submission GitHub refused, then the review finished elsewhere: the form starts afresh, refusal and all", async () => {
  const { submitted, finishedElsewhere } = await approveOnGitHub(true);
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  assert.match((await screen.findByRole("alert")).textContent ?? "", /GitHub refused it/);
  await finishedElsewhere();
  await assertFreshForm(submitted, 1);
});

test("Approve chosen, then the forge allows only Comment: Comment is there to choose, and Submit sends it", async () => {
  let comments = withDrafts([1, 2]);
  const submitted: unknown[] = [];
  const view = renderSlot({ component: ReviewSubmit }, PROPS, {
    experimental_rpcContract: prReviewsContract,
    rpc: { comments: async () => comments, submitReview: async (input: unknown) => void submitted.push(input) },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
  fireEvent.click(screen.getByRole("radio", { name: /Approve/ }));

  comments = withDrafts([1, 2], ["COMMENT"]);
  await view.behavior.experimental_invalidateRpc(null);
  assert.equal((await screen.findByRole("alert")).textContent, "You can't submit as that any more. Choose again.");
  assert.equal(screen.queryByRole("radio", { name: /Approve/ }), null);
  fireEvent.click(screen.getByRole("radio", { name: /Comment/ }));
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await waitFor(() => assert.equal(submitted.length, 1));
  assert.deepEqual(submitted[0], { projectId: "proj_app", number: 5, repo: REPO, reviewId: "drafts:1,2", event: "COMMENT", body: "", headSha: "a".repeat(40) });
});
