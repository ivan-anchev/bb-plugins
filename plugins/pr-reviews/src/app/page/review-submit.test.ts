import "../test-browser.ts";
import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { z } from "zod";
import type { ForgeComment } from "../../comments/thread-schema.ts";
import { reviewSubmissionSchema, type ReviewSubmitted } from "../../comments/review-schema.ts";
import type { PrComments } from "../../comments/timeline-schema.ts";
import { prReviewsContract } from "../../contract.ts";
import { repoSchema } from "../../forge/repo.ts";
import { answerFrom, failed, gatewayFailed, gitlab, glabFailed, HEAD, P, requests, write, type GitLab } from "../../gitlab/writes/test-glab.ts";

// Finish review counts every comment in the reader's pending review: GitLab's drafts on the
// conversation as well as those in threads.
const { ReviewSubmit } = await import("./review-submit.tsx");
const { forgeFor } = await import("../../forge/forge.ts");

// why: a fake whose answer the contract refuses shows "Invalid input" in the form, which a test
// asserting only what was sent would pass over.
afterEach(() => {
  const invalid = screen.queryAllByText(/Invalid input/).map((element) => element.textContent);
  cleanup();
  assert.deepEqual(invalid, [], "the form shows no answer the contract refused");
});

const REPO = repoSchema.parse("gitlab:gitlab.com/group/app");
const URL = "https://gitlab.com/group/app/-/merge_requests/5";
const draft = (id: number): ForgeComment => ({ id, url: URL, author: { login: "ivan.anchev23", bot: false }, body: `Draft ${id}`, createdAt: null, pending: true });

// why a button, not an empty ref: a review the forge takes hands focus to it.
const PROPS = { target: { projectId: "proj_app", number: 5 }, repo: REPO, headSha: "a".repeat(40), focusAfter: { current: document.createElement("button") } };

const COMMENTS: PrComments = {
  threads: [{ id: "draft_1", path: "cart.js", resolvedBy: null, outdated: false, subject: { kind: "file" }, comments: [draft(1)] }],
  timeline: [{ kind: "comment", id: "draft_2", comment: draft(2) }],
  changedPaths: ["cart.js"],
  viewer: { author: false, pendingReviewId: "drafts", events: ["COMMENT", "APPROVE"] },
};

test("a draft on the conversation counts as a pending comment, beside one in a thread", async () => {
  renderSlot({ component: ReviewSubmit }, PROPS, { experimental_rpcContract: prReviewsContract, rpc: { comments: async () => COMMENTS } });
  assert.ok(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
});

test("on GitLab, Approve chosen before new commits arrive must be chosen again, and nothing submits meanwhile", async () => {
  const submitted: unknown[] = [];
  const view = renderSlot({ component: ReviewSubmit }, PROPS, {
    experimental_rpcContract: prReviewsContract,
    rpc: { comments: async () => COMMENTS, submitReview: async (input: unknown) => takenWhole(submitted, input) },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
  fireEvent.click(await screen.findByRole("radio", { name: /Approve/ }));

  view.lifecycle.rerender(createElement(ReviewSubmit, { ...PROPS, headSha: "b".repeat(40) }));
  assert.equal((await screen.findByRole("alert")).textContent, "New commits were pushed since you chose Approve. Choose it again to approve them.");
  const submit = screen.getByRole("button", { name: "Submit review" });
  assert.equal(submit.getAttribute("aria-disabled"), "true");
  fireEvent.click(submit);
  assert.deepEqual(submitted, []);

  fireEvent.click(screen.getByRole("radio", { name: /Approve/ }));
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  assert.ok(await screen.findByText("Review submitted"));
  assert.deepEqual(submitted, [{ projectId: "proj_app", number: 5, repo: REPO, reviewId: "drafts", event: "APPROVE", body: "", headSha: "b".repeat(40) }]);
});

/** A submitReview fake's answer that the forge took the review whole, keeping what was sent in `submitted`. */
function takenWhole(submitted: unknown[], input: unknown): ReviewSubmitted {
  submitted.push(input);
  return { kind: "taken" };
}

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
    rpc: {
      comments: async () => comments,
      discardReview: async (input: unknown) => {
        discarded.push(input);
        return {};
      },
    },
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
  assert.ok(await screen.findByText("Review discarded"));
  assert.deepEqual(discarded, [{ projectId: "proj_app", number: 5, repo: REPO, reviewId: "drafts:3" }]);
});

for (const author of [false, true]) {
  test(`drafts published but the summary refused: the summary counts as sent, and once the read has no pending review, the popover keeps the refusal (${author ? "the MR's author" : "a reviewer"})`, async () => {
    let comments = withDrafts([1, 2], ["COMMENT"], author);
    const refusal = "Your comments were published, but GitLab answered: Note can't be blank. Refresh to check whether your summary reached it.";
    const view = renderSlot({ component: ReviewSubmit }, PROPS, {
      experimental_rpcContract: prReviewsContract,
      rpc: {
        comments: async () => comments,
        // GitLab published the drafts, so a read from now on has none.
        submitReview: async () => {
          comments = withDrafts([], ["COMMENT"], author);
          return { kind: "summarySent", caveat: refusal, left: [null] };
        },
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Summary" }), { target: { value: "Ship it." } });
    fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
    assert.equal((await screen.findByRole("alert")).textContent, refusal);

    await view.behavior.experimental_invalidateRpc(null);
    await screen.findByRole("button", { name: "Review" });
    assert.equal((screen.getByRole("textbox") as HTMLTextAreaElement).value, "");
    assert.equal(screen.getByRole("alert").textContent, refusal);
  });
}

test("drafts published but the summary refused, with the comments read landing before the submission's answer: the refusal still stays, and the summary counts as sent", async () => {
  let comments = withDrafts([1, 2]);
  const refusal = "Your comments were published, but GitLab answered: Note can't be blank. Refresh to check whether your summary reached it.";
  let answer = (_submitted: ReviewSubmitted) => {};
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
  answer({ kind: "summarySent", caveat: refusal, left: [null] });
  assert.equal((await screen.findByRole("alert")).textContent, refusal);
  assert.equal((screen.getByRole("textbox") as HTMLTextAreaElement).value, "");
});

// The reader's GitLab review submitted through the GitLab adapter to a fake glab (test-glab.ts), on
// the sandbox's !2.
const SANDBOX = { ...PROPS, target: { projectId: "proj_sandbox", number: 2 }, repo: repoSchema.parse("gitlab:gitlab.com/test-group1121950/bb-pr-reviews-sandbox"), headSha: HEAD };
const UNSURE = "PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.";

/**
 * Opens the review form on the sandbox's drafts in `state`: Finish review on its two, or Review with
 * none. As its author or a reviewer allowed `events`, chooses `event` and types `summary`;
 * submitting sends it through the GitLab adapter to `state`, as discarding does. Each submission's
 * answer waits for the test to release it, once the adapter has its result. A comments read fails
 * while `readFails` says so.
 */
async function finishOnGitLab(
  state: GitLab,
  { author = false, events = ["COMMENT", "APPROVE"], event = "Comment", summary, readFails = () => false }: { author?: boolean; events?: PrComments["viewer"]["events"]; event?: string; summary: string; readFails?: () => boolean },
) {
  answerFrom(state);
  const releases: (() => void)[] = [];
  const view = renderSlot({ component: ReviewSubmit }, SANDBOX, {
    experimental_rpcContract: prReviewsContract,
    rpc: {
      // `readFails`: whether this read of the comments fails, as when GitLab doesn't answer it.
      comments: async () => {
        if (readFails()) throw new Error("GitLab didn't answer in time. Try again.");
        return withDrafts(state.drafts.map((draft) => draft.id), events, author);
      },
      submitReview: async (input: unknown) => {
        const submitted = await forgeFor(SANDBOX.repo).submitReview(SANDBOX.repo, 2, reviewSubmissionSchema.parse(input));
        await new Promise<void>((resolve) => releases.push(resolve));
        return submitted;
      },
      discardReview: async (input: unknown) => {
        const { reviewId } = z.object({ reviewId: z.string() }).parse(input);
        await forgeFor(SANDBOX.repo).discardReview(SANDBOX.repo, 2, reviewId);
        return {};
      },
    },
  });
  const finishing = state.drafts.length > 0;
  fireEvent.click(await screen.findByRole("button", { name: finishing ? "Finish review, 2 pending comments" : "Review" }));
  if (events.length > 1) fireEvent.click(screen.getByRole("radio", { name: new RegExp(`^${event}`) }));
  fireEvent.change(screen.getByRole("textbox", { name: finishing ? "Summary" : "Comment" }), { target: { value: summary } });
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await waitFor(() => assert.equal(releases.length, 1));
  /** The comments read again, with the drafts GitLab has now: none. */
  const readsNoDrafts = async () => {
    assert.deepEqual(state.drafts, [], "GitLab published the drafts");
    await view.behavior.experimental_invalidateRpc(null);
    await screen.findByRole("button", { name: "Review" });
  };
  return { view, releases, readsNoDrafts };
}

const twoDrafts = () => [{ id: 1, note: "Draft 1" }, { id: 2, note: "Draft 2" }];

/** GitLab publishes the drafts, but a gateway in front of it answers 504. */
function behindGateway(): GitLab {
  const state = gitlab({ drafts: twoDrafts() });
  state.failing.set("POST P/draft_notes/bulk_publish", gatewayFailed(504));
  return state;
}

const alertTexts = () => screen.queryAllByRole("alert").map((alert) => alert.textContent);

for (const author of [false, true]) {
  for (const refresh of ["after", "before"] as const) {
    test(`GitLab publishes the drafts but a gateway answers 504, and the comments read with no drafts lands ${refresh} the submission's answer: the summary counts as sent, the popover keeps the warning, and the next submission starts without it (${author ? "the MR's author" : "a reviewer"})`, async () => {
      const state = behindGateway();
      const { releases, readsNoDrafts } = await finishOnGitLab(state, { author, events: author ? ["COMMENT"] : ["COMMENT", "APPROVE"], summary: "Ship it." });
      if (refresh === "before") {
        await readsNoDrafts();
        assert.ok(screen.getByRole("button", { name: "Submitting…" }), "the popover stays open while the submission is under way");
      }
      releases[0]!();
      assert.equal((await screen.findByRole("alert")).textContent, UNSURE);
      if (refresh === "after") await readsNoDrafts();

      const box = screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement;
      assert.equal(box.value, "", "the popover is still open, the summary GitLab may have published cleared");
      assert.deepEqual(alertTexts(), [UNSURE]);

      state.failing.clear();
      fireEvent.change(box, { target: { value: "One more thing." } });
      fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
      await screen.findByRole("button", { name: "Submitting…" });
      assert.deepEqual(alertTexts(), [], "the new submission starts without the old warning");
      await waitFor(() => assert.equal(releases.length, 2));
      releases[1]!();
      assert.ok(await screen.findByText("Review submitted"));
      assert.deepEqual(alertTexts(), []);
      assert.deepEqual(
        requests().filter((request) => request.args.includes(`${P}/draft_notes/bulk_publish`)),
        [write("POST", `${P}/draft_notes/bulk_publish`, { note: "Ship it.", reviewer_state: "reviewed" }), write("POST", `${P}/draft_notes/bulk_publish`, { note: "One more thing.", reviewer_state: "reviewed" })],
        "the new review is sent as a comment, without the summary GitLab may have published",
      );
    });
  }
}

test("Approve's publish answered 504, then new commits: the warning that it may have happened stays beside the call to choose Approve again", async () => {
  const { view, releases, readsNoDrafts } = await finishOnGitLab(behindGateway(), { event: "Approve", summary: "Ship it." });
  releases[0]!();
  await screen.findByRole("alert");
  await readsNoDrafts();
  view.lifecycle.rerender(createElement(ReviewSubmit, { ...SANDBOX, headSha: "b".repeat(40) }));
  await waitFor(() => assert.equal(alertTexts().length, 2));
  assert.deepEqual(alertTexts(), [`Approved. ${UNSURE}`, "New commits were pushed since you chose Approve. Choose it again to approve them."]);
});

/** Typing as the reader does, which a read-only box ignores. */
const typist = () => userEvent.setup({ skipHover: true });

// After a publish is sent, whatever follows, the summary counts as sent: each way GitLab leaves a
// request for changes unconfirmed, and what the caveat says of it.
const UNCHECKED = "GitLab published your review, but PR Reviews couldn't check that all of it went through: HTTP 504. Refresh to check it.";
const afterPublish: [string, (state: GitLab) => void, (comments: string) => string][] = [
  ["a gateway answers the publish 504", (state) => state.failing.set("POST P/draft_notes/bulk_publish", gatewayFailed(504)), () => UNSURE],
  ["the publish is answered with an HTML 500", (state) => state.failing.set("POST P/draft_notes/bulk_publish", glabFailed(500, "<html><body><h1>500 Internal Server Error</h1></body></html>\n", "glab: HTTP 500\n")), () => UNSURE],
  ["the publish is answered with a JSON 500", (state) => state.failing.set("POST P/draft_notes/bulk_publish", failed(500, "500 Internal Server Error")), () => UNSURE],
  ["the read of the reader fails", (state) => state.failing.set("GET user", gatewayFailed(504)), () => UNCHECKED],
  ["the read of the reviewers fails", (state) => state.failing.set("GET P/reviewers?per_page=100&page=1", gatewayFailed(504)), () => UNCHECKED],
  ["GitLab doesn't record it", (state) => void (state.reviewerState = "reviewed"), (comments) => `${comments}GitLab didn't record your request for changes: it lists you as reviewed. Request changes on GitLab.`],
];

/** Requests changes with "Needs work." on the sandbox in `state`, its drafts or none, once `fail` has GitLab leave it unconfirmed. */
async function requestChangesUnconfirmed(state: GitLab, fail: (state: GitLab) => void) {
  fail(state);
  return finishOnGitLab(state, { events: ["COMMENT", "APPROVE", "REQUEST_CHANGES"], event: "Request changes", summary: "Needs work." });
}

for (const [failure, fail, caveat] of afterPublish) {
  for (const drafts of [twoDrafts(), []]) {
    test(`a request for changes whose publish was sent, then ${failure} (${drafts.length === 0 ? "a new review, no drafts" : "with drafts"}): the summary can't be edited while it sends, is cleared once answered, the warning stays past the refresh, and the retry sends no note`, async () => {
      const state = gitlab({ drafts, reviewerState: "requested_changes" });
      const { releases, readsNoDrafts } = await requestChangesUnconfirmed(state, fail);
      const user = typist();
      // While Submitting… shows, GitLab has the publish, "Needs work." and all.
      const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;
      await user.type(box(), " Now.");
      assert.equal(box().value, "Needs work.", "typing doesn't change the summary while it sends");
      releases[0]!();
      const warning = caveat(drafts.length === 0 ? "" : "Your comments were published, but ");
      assert.equal((await screen.findByRole("alert")).textContent, warning);
      await readsNoDrafts();

      assert.equal(box().value, "", "the summary GitLab may have published is cleared");
      assert.deepEqual(alertTexts(), [warning]);
      await user.type(box(), "Typed.");
      assert.equal(box().value, "Typed.", "typing changes the box once the answer is in");
      await user.clear(box());

      // The reader requests changes again, which GitLab now answers and records.
      state.failing.clear();
      state.reviewerState = "requested_changes";
      fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
      await waitFor(() => assert.equal(releases.length, 2));
      releases[1]!();
      assert.ok(await screen.findByText("Review submitted"));
      const publishes = requests().filter((request) => request.args.includes(`${P}/draft_notes/bulk_publish`));
      assert.deepEqual(publishes, [
        write("POST", `${P}/draft_notes/bulk_publish`, { note: "Needs work.", reviewer_state: "requested_changes" }),
        write("POST", `${P}/draft_notes/bulk_publish`, { reviewer_state: "requested_changes" }),
      ]);
    });
  }
}

test("an unrecorded request for changes on a new review, then the reader adds a draft on a line: Finish review starts afresh, Comment chosen and no warning", async () => {
  const state = gitlab({ reviewerState: "reviewed" });
  const { view, releases } = await requestChangesUnconfirmed(state, () => {});
  releases[0]!();
  await screen.findByRole("alert");
  // The reader closes the form, then adds a comment on a line to a new pending review.
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("textbox"), null));
  await forgeFor(SANDBOX.repo).addReviewComment(SANDBOX.repo, 2, { kind: "line", commit: HEAD, path: "cart.js", start: null, end: { side: "new", line: 7 }, body: "Why?" }, null);
  await view.behavior.experimental_invalidateRpc(null);

  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 1 pending comment" }));
  assert.equal((screen.getByRole("radio", { name: /^Request changes/ }) as HTMLInputElement).checked, false);
  assert.equal((screen.getByRole("radio", { name: /^Comment/ }) as HTMLInputElement).checked, true);
  assert.deepEqual(alertTexts(), []);
  assert.equal((screen.getByRole("textbox", { name: "Summary" }) as HTMLTextAreaElement).value, "");
});

// bb never erases what the reader typed: a summary GitLab may have posted leaves the box, so no
// retry sends it again, and waits beside it until the reader puts it back, copies or dismisses it.
const held = () => screen.queryByRole("region", { name: "What you wrote" })?.querySelector("blockquote")?.textContent ?? null;
const publishes = () => requests().filter((request) => request.args.includes(`${P}/draft_notes/bulk_publish`));

test("a publish GitLab answers 500 'Not allowed to create notes', as on a locked discussion: the summary leaves the box but stays in sight, a retry sends no note, and the reader copies it or puts it back to edit and send", async () => {
  // GitLab refuses before any write, so every draft stays; its API answers that refusal 500.
  const state = gitlab({ drafts: twoDrafts(), keeps: [1, 2] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(500, "Not allowed to create notes"));
  // An indented first line, as a Markdown code block starts: the request trims it, recovery never does.
  const summary = "    npm run docs\n\nShip it once the docs land.";
  const { view, releases } = await finishOnGitLab(state, { summary });
  releases[0]!();
  assert.equal((await screen.findByRole("alert")).textContent, UNSURE);
  const box = () => screen.getByRole("textbox", { name: "Summary" }) as HTMLTextAreaElement;
  assert.equal(box().value, "", "the summary GitLab may have posted is out of the box");
  assert.equal(screen.getByRole("region", { name: "What you wrote" }).querySelector("p")?.textContent, "What you wrote may have been posted:");
  assert.equal(held(), summary);

  // The read still lists both drafts: the warning and the summary stay.
  await view.behavior.experimental_invalidateRpc(null);
  await screen.findByRole("button", { name: "Finish review, 2 pending comments" });
  assert.deepEqual(alertTexts(), [UNSURE]);
  assert.equal(held(), summary);

  // The reader retries as it is: no note is sent, and the summary stays out of the box.
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await waitFor(() => assert.equal(releases.length, 2));
  releases[1]!();
  await screen.findByRole("button", { name: "Submit review" });
  assert.equal(held(), summary);
  assert.deepEqual(publishes(), [write("POST", `${P}/draft_notes/bulk_publish`, { note: summary.trim(), reviewer_state: "reviewed" }), write("POST", `${P}/draft_notes/bulk_publish`, { reviewer_state: "reviewed" })]);

  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  assert.ok(await screen.findByRole("button", { name: "Copied" }));
  assert.deepEqual(view.inspection.experimental_clipboardWrites, [{ text: summary }]);

  // The reader decides it never went: they put it back, edit it, and send it once GitLab takes it.
  const user = typist();
  await user.click(screen.getByRole("button", { name: "Put back" }));
  assert.equal(held(), null, "it is back in the box, and only there");
  assert.equal(document.activeElement, box());
  await user.type(box(), " Merging.");
  assert.equal(box().value, `${summary} Merging.`);
  state.failing.clear();
  state.keeps = [];
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await waitFor(() => assert.equal(releases.length, 3));
  releases[2]!();
  assert.ok(await screen.findByText("Review submitted"));
  assert.deepEqual(publishes().at(-1), write("POST", `${P}/draft_notes/bulk_publish`, { note: `${summary} Merging.`.trim(), reviewer_state: "reviewed" }));
});

test("a publish GitLab answers 500 with both drafts still listed, then the reader deletes them on GitLab: once the read finds them gone, the warning goes, and the summary stays", async () => {
  const state = gitlab({ drafts: twoDrafts(), keeps: [1, 2] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(500, "Not allowed to create notes"));
  const { view, releases } = await finishOnGitLab(state, { summary: "Ship it." });
  releases[0]!();
  assert.equal((await screen.findByRole("alert")).textContent, UNSURE);
  await view.behavior.experimental_invalidateRpc(null);
  await screen.findByRole("button", { name: "Finish review, 2 pending comments" });
  assert.deepEqual(alertTexts(), [UNSURE], "the read shows the drafts the submission left");

  await forgeFor(SANDBOX.repo).discardReview(SANDBOX.repo, 2, "drafts:1,2");
  await view.behavior.experimental_invalidateRpc(null);
  fireEvent.click(await screen.findByRole("button", { name: "Review" }));
  assert.deepEqual(alertTexts(), [], "no warning about drafts that are gone");
  assert.equal(held(), "Ship it.");
});

test("with a summary held, Esc never leaves the MR page: with the form closed, nor while the control says a later review went", async () => {
  const state = behindGateway();
  const { releases } = await finishOnGitLab(state, { summary: "Ship it." });
  releases[0]!();
  await screen.findByRole("alert");
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("textbox"), null));
  assert.equal(fireEvent.keyDown(document.body, { key: "Escape" }), false, "the form closed, bb's Esc is held");

  state.failing.clear();
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), { target: { value: "One more thing." } });
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await waitFor(() => assert.equal(releases.length, 2));
  releases[1]!();
  assert.ok(await screen.findByText("Review submitted"));
  assert.equal(fireEvent.keyDown(document.body, { key: "Escape" }), false, "the form gone for the status, bb's Esc is still held");
});

test("a summary put back beside text the reader typed since is added after it, never over it", async () => {
  const { releases } = await finishOnGitLab(behindGateway(), { summary: "Ship it." });
  releases[0]!();
  await screen.findByRole("alert");
  const box = screen.getByRole("textbox") as HTMLTextAreaElement;
  const user = typist();
  await user.type(box, "One more thing.");
  await user.click(screen.getByRole("button", { name: "Put back" }));
  assert.equal(box.value, "One more thing.\n\nShip it.");
  assert.equal(held(), null);
});

test("Dismiss lets go of a summary the reader no longer needs", async () => {
  const { releases } = await finishOnGitLab(behindGateway(), { summary: "Ship it." });
  releases[0]!();
  await screen.findByRole("alert");
  await typist().click(screen.getByRole("button", { name: "Dismiss" }));
  assert.equal(held(), null);
  assert.equal((screen.getByRole("textbox") as HTMLTextAreaElement).value, "");
});

for (const [how, moveOn] of [
  ["the reader discards the draft left elsewhere", (_state: GitLab) => forgeFor(SANDBOX.repo).discardReview(SANDBOX.repo, 2, "drafts:2")],
  ["the reader publishes the draft left on GitLab", async (state: GitLab) => void (state.drafts = [])],
] as const) {
  for (const author of [false, true]) {
    for (const putBack of ["before", "after"] as const) {
      test(`a publish that left 1 of 2 drafts, then ${how}, the summary put back ${putBack} that (${author ? "the MR's author" : "a reviewer"}): once the read finds the draft gone, its caveat goes, and the summary is never lost`, async () => {
        const state = gitlab({ drafts: twoDrafts(), keeps: [2] });
        state.failing.set("POST P/draft_notes/bulk_publish", failed(422, "Unable to publish draft note."));
        const { view, releases } = await finishOnGitLab(state, { author, events: author ? ["COMMENT"] : ["COMMENT", "APPROVE"], summary: "Ship it." });
        releases[0]!();
        const caveat = "1 of your 2 comments was published, and 1 is still a draft: Unable to publish draft note. Submit it again.";
        assert.equal((await screen.findByRole("alert")).textContent, caveat);
        await view.behavior.experimental_invalidateRpc(null);
        await screen.findByRole("button", { name: "Finish review, 1 pending comment" });
        assert.deepEqual(alertTexts(), [caveat], "the read shows the draft the submission left");
        const user = typist();
        if (putBack === "before") await user.click(screen.getByRole("button", { name: "Put back" }));

        await moveOn(state);
        await view.behavior.experimental_invalidateRpc(null);
        fireEvent.click(await screen.findByRole("button", { name: "Review" }));
        assert.deepEqual(alertTexts(), [], "no caveat about a draft that is gone");
        if (putBack === "after") {
          assert.equal(held(), "Ship it.");
          await user.click(screen.getByRole("button", { name: "Put back" }));
        }
        assert.equal(held(), null);
        const box = screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement;
        assert.equal(box.value, "Ship it.", "the summary is in the box, and the form still there");
        await user.type(box, " Now.");
        assert.equal(box.value, "Ship it. Now.");
      });
    }
  }
}

test("a publish that left 1 of 2 drafts, then the form's read after the answer fails: the caveat stays, a Refresh that shows the draft keeps it, and once the draft goes, so does the caveat", async () => {
  let failing = false;
  let failedReads = 0;
  const readFails = () => failing && ++failedReads > 0;
  const state = gitlab({ drafts: twoDrafts(), keeps: [2] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(422, "Unable to publish draft note."));
  const { view, releases } = await finishOnGitLab(state, { summary: "Ship it.", readFails });
  const caveat = "1 of your 2 comments was published, and 1 is still a draft: Unable to publish draft note. Submit it again.";
  // The comments read still shows both drafts, from before the submission, and the next read fails.
  failing = true;
  releases[0]!();
  assert.equal((await screen.findByRole("alert")).textContent, caveat);
  await waitFor(() => assert.ok(failedReads > 0, "the form read the comments again"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(alertTexts(), [caveat], "a failed read settles nothing");
  assert.ok(screen.getByRole("button", { name: "Finish review, 2 pending comments" }), "the read shown is the one from before the submission");

  failing = false;
  await view.behavior.experimental_invalidateRpc(null);
  await screen.findByRole("button", { name: "Finish review, 1 pending comment" });
  assert.deepEqual(alertTexts(), [caveat], "the Refresh shows the draft the submission left");

  await forgeFor(SANDBOX.repo).discardReview(SANDBOX.repo, 2, "drafts:2");
  await view.behavior.experimental_invalidateRpc(null);
  fireEvent.click(await screen.findByRole("button", { name: "Review" }));
  assert.deepEqual(alertTexts(), []);
  assert.equal(held(), "Ship it.");
});

test("a summary put back, then the reader discards the draft a partial publish left with Discard review: once the read drops it, the box still holds the summary", async () => {
  const state = gitlab({ drafts: twoDrafts(), keeps: [2] });
  state.failing.set("POST P/draft_notes/bulk_publish", failed(422, "Unable to publish draft note."));
  const { view, releases } = await finishOnGitLab(state, { summary: "Ship it." });
  releases[0]!();
  await screen.findByRole("alert");
  await view.behavior.experimental_invalidateRpc(null);
  await screen.findByRole("button", { name: "Finish review, 1 pending comment" });
  const user = typist();
  await user.click(screen.getByRole("button", { name: "Put back" }));
  assert.equal((screen.getByRole("textbox", { name: "Summary" }) as HTMLTextAreaElement).value, "Ship it.");

  await user.click(screen.getByRole("button", { name: "Discard review" }));
  await user.click(screen.getByRole("button", { name: "Discard" }));
  assert.ok(await screen.findByText("Review discarded"));
  assert.deepEqual(state.drafts, [], "the draft is gone from GitLab");
  assert.equal(fireEvent.keyDown(document.body, { key: "Escape" }), false, "while the status shows, Esc doesn't leave the MR with the box");
  await view.behavior.experimental_invalidateRpc(null);
  fireEvent.click(await screen.findByRole("button", { name: "Review" }));
  const box = screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement;
  assert.equal(box.value, "Ship it.");
  await user.type(box, " Now.");
  assert.equal(box.value, "Ship it. Now.");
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
        return { kind: "taken" };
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

test("on GitHub, which takes a review whole, the summary stays editable while the review sends", async () => {
  let answer = (_submitted: ReviewSubmitted) => {};
  renderSlot({ component: ReviewSubmit }, { ...PROPS, repo: GITHUB }, {
    experimental_rpcContract: prReviewsContract,
    rpc: { comments: async () => githubComments("PRR_1"), submitReview: () => new Promise((resolve) => (answer = resolve)) },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 0 pending comments" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Summary" }), { target: { value: "Looks good." } });
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  await screen.findByRole("button", { name: "Submitting…" });
  const box = screen.getByRole("textbox", { name: "Summary" }) as HTMLTextAreaElement;
  await typist().type(box, " Ship it.");
  assert.equal(box.value, "Looks good. Ship it.");
  answer({ kind: "taken" });
  assert.ok(await screen.findByText("Review submitted"));
});

test("Approve chosen, then the forge allows only Comment: Comment is there to choose, and Submit sends it", async () => {
  let comments = withDrafts([1, 2]);
  const submitted: unknown[] = [];
  const view = renderSlot({ component: ReviewSubmit }, PROPS, {
    experimental_rpcContract: prReviewsContract,
    rpc: { comments: async () => comments, submitReview: async (input: unknown) => takenWhole(submitted, input) },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Finish review, 2 pending comments" }));
  fireEvent.click(screen.getByRole("radio", { name: /Approve/ }));

  comments = withDrafts([1, 2], ["COMMENT"]);
  await view.behavior.experimental_invalidateRpc(null);
  assert.equal((await screen.findByRole("alert")).textContent, "You can't submit as that any more. Choose again.");
  assert.equal(screen.queryByRole("radio", { name: /Approve/ }), null);
  fireEvent.click(screen.getByRole("radio", { name: /Comment/ }));
  fireEvent.click(screen.getByRole("button", { name: "Submit review" }));
  assert.ok(await screen.findByText("Review submitted"));
  assert.deepEqual(submitted, [{ projectId: "proj_app", number: 5, repo: REPO, reviewId: "drafts:1,2", event: "COMMENT", body: "", headSha: "a".repeat(40) }]);
});
