import assert from "node:assert/strict";
import { test } from "node:test";
import type { ViewerReview } from "../../../comments/review-schema.ts";
import type { ReviewThread } from "../../../comments/thread-schema.ts";
import { repoSchema } from "../../../forge/repo.ts";
import { wordsFor } from "../../../forge/words.ts";
import { boxActionsOf, descriptionOf, placeholderOf, sendOptionsOf, selectedOf, sendLabelOf, type BoxActions, type SendOption } from "./box-actions.ts";

const EVENTS = ["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const;
const REVIEWER: ViewerReview = { author: false, pendingReviewId: null, events: [...EVENTS] };
const AUTHOR: ViewerReview = { author: true, pendingReviewId: null, events: ["COMMENT"] };
const PENDING: ViewerReview = { author: false, pendingReviewId: "PRR_1", events: [...EVENTS] };
const GITHUB = wordsFor(repoSchema.parse("owner/name"));

const draftThread = (pending: boolean): ReviewThread => ({
  id: pending ? "draft_301" : "6a9c1a",
  path: "cart.js",
  resolvedBy: null,
  outdated: false,
  subject: { kind: "file" },
  comments: [{ id: 301, url: "https://gitlab.com/group/app/-/merge_requests/5", author: { login: "ivan.anchev23", bot: false }, body: "Why?", ...(pending ? { createdAt: null, pending: true } : { createdAt: "2026-12-11T09:00:00Z", pending: false }) }],
});

// What a box is on: lines, a reply in a published thread, or the conversation.
const LINES = { kind: "lines" } as const;
const REPLY = { kind: "reply", thread: draftThread(false) } as const;
const CONVERSATION = { kind: "conversation" } as const;

test("a reviewer on lines at the PR's head can comment at once or start a review", () => {
  assert.deepEqual(boxActionsOf(LINES, REVIEWER, true, "github"), { kind: "both", reviewId: null });
});

test("the PR's author, lines on an older commit, a reply and the conversation only post, as before", () => {
  assert.deepEqual(boxActionsOf(LINES, AUTHOR, true, "github"), { kind: "publish" });
  assert.deepEqual(boxActionsOf(LINES, REVIEWER, false, "github"), { kind: "publish" }, "GitHub puts a review comment on the head");
  assert.deepEqual(boxActionsOf(REPLY, REVIEWER, true, "github"), { kind: "publish" });
  assert.deepEqual(boxActionsOf(CONVERSATION, REVIEWER, true, "github"), { kind: "publish" });
});

test("until the reader's review is read, the box posts as it always has", () => {
  assert.deepEqual(boxActionsOf(LINES, undefined, true, "github"), { kind: "publish" });
});

test("with a pending review, lines and replies go only into it, which GitHub requires, whoever the reader is", () => {
  const review = { kind: "review", reviewId: "PRR_1" };
  assert.deepEqual(boxActionsOf(LINES, PENDING, true, "github"), review);
  assert.deepEqual(boxActionsOf(LINES, PENDING, false, "github"), review, "and the box says why it can't take these lines");
  assert.deepEqual(boxActionsOf(REPLY, PENDING, true, "github"), review);
  assert.deepEqual(boxActionsOf(LINES, { ...PENDING, author: true }, true, "github"), review);
  assert.deepEqual(boxActionsOf(CONVERSATION, PENDING, true, "github"), { kind: "publish" }, "a conversation comment is never in a review");
});

const PUBLISH: BoxActions = { kind: "publish" };
const BOTH: BoxActions = { kind: "both", reviewId: null };
const IN_REVIEW: BoxActions = { kind: "review", reviewId: "PRR_1" };

// Each option as `mode`, or `mode!` when it can't send.
const shown = (options: readonly SendOption[]) => options.map(({ mode, reason }) => (reason === null ? mode : `${mode}!`));
const reasonOf = (options: readonly SendOption[], mode: string) => options.find((option) => option.mode === mode)?.reason;

test("Send as shows Ask and Comment, and Review while the reader can start a review or has one", () => {
  assert.deepEqual(shown(sendOptionsOf("lines", PUBLISH, true, true, GITHUB)), ["ask", "comment"]);
  assert.deepEqual(shown(sendOptionsOf("lines", BOTH, true, true, GITHUB)), ["ask", "comment", "review"]);
  assert.deepEqual(shown(sendOptionsOf("lines", IN_REVIEW, true, true, GITHUB)), ["ask", "comment!", "review"]);
  assert.deepEqual(shown(sendOptionsOf("reply", IN_REVIEW, true, true, GITHUB)), ["ask", "comment!", "review"]);
});

test("an option that can't send says why", () => {
  const noAgentReview = sendOptionsOf("lines", BOTH, false, true, GITHUB);
  assert.deepEqual(shown(noAgentReview), ["ask!", "comment", "review"]);
  assert.equal(reasonOf(noAgentReview, "ask"), "Start an agent review to ask about these lines.");
  const pending = sendOptionsOf("lines", IN_REVIEW, true, true, GITHUB);
  assert.equal(reasonOf(pending, "comment"), "GitHub holds new comments while your review is pending. Add this to the review instead.");
  const olderCommit = sendOptionsOf("lines", IN_REVIEW, true, false, GITHUB);
  assert.deepEqual(shown(olderCommit), ["ask", "comment!", "review!"]);
  assert.equal(reasonOf(olderCommit, "review"), "Your review takes comments on the PR's latest commit only. Refresh, then comment from the Changes tab.");
});

test("the conversation has Comment alone, which never waits on a review or the agent", () => {
  assert.deepEqual(shown(sendOptionsOf("conversation", PUBLISH, false, true, GITHUB)), ["comment"]);
  assert.deepEqual(shown(sendOptionsOf("conversation", IN_REVIEW, false, false, GITHUB)), ["comment"]);
});

test("a box sends as Comment, or Review while a review is pending, until the reader picks", () => {
  assert.equal(selectedOf(sendOptionsOf("lines", BOTH, true, true, GITHUB), BOTH, null).mode, "comment");
  assert.equal(selectedOf(sendOptionsOf("lines", PUBLISH, true, true, GITHUB), PUBLISH, null).mode, "comment");
  assert.equal(selectedOf(sendOptionsOf("lines", IN_REVIEW, true, true, GITHUB), IN_REVIEW, null).mode, "review");
  assert.equal(selectedOf(sendOptionsOf("conversation", PUBLISH, true, true, GITHUB), PUBLISH, "ask").mode, "comment");
});

test("the reader's pick holds in every box where it can send, and gives way where it can't", () => {
  assert.equal(selectedOf(sendOptionsOf("lines", BOTH, true, true, GITHUB), BOTH, "review").mode, "review");
  assert.equal(selectedOf(sendOptionsOf("lines", BOTH, true, true, GITHUB), BOTH, "ask").mode, "ask");
  assert.equal(selectedOf(sendOptionsOf("lines", PUBLISH, true, true, GITHUB), PUBLISH, "review").mode, "comment", "the author has no Review");
  assert.equal(selectedOf(sendOptionsOf("lines", IN_REVIEW, true, true, GITHUB), IN_REVIEW, "comment").mode, "review", "Comment waits on the review");
  assert.equal(selectedOf(sendOptionsOf("lines", BOTH, false, true, GITHUB), BOTH, "ask").mode, "comment", "no agent review to ask");
});

test("when the default can't send either, the box sends as the first option that can", () => {
  assert.equal(selectedOf(sendOptionsOf("lines", IN_REVIEW, true, false, GITHUB), IN_REVIEW, null).mode, "ask");
  assert.equal(selectedOf(sendOptionsOf("lines", IN_REVIEW, false, false, GITHUB), IN_REVIEW, null).mode, "ask", "with none that can, the first");
});

test("the send button and the placeholder name what the draft goes as", () => {
  assert.deepEqual(
    (["ask", "comment", "review"] as const).map((mode) => [sendLabelOf("lines", mode), placeholderOf("lines", mode, GITHUB)]),
    [
      ["Ask the agent", "Ask the agent about these lines"],
      ["Comment", "Leave a comment on GitHub"],
      ["Add to review", "Add a comment to your review"],
    ],
  );
  assert.deepEqual(
    (["ask", "comment", "review"] as const).map((mode) => [sendLabelOf("reply", mode), placeholderOf("reply", mode, GITHUB)]),
    [
      ["Ask the agent", "Ask the agent about this thread"],
      ["Reply", "Reply on GitHub"],
      ["Add to review", "Add a reply to your review"],
    ],
  );
  assert.deepEqual([sendLabelOf("conversation", "comment"), placeholderOf("conversation", "comment", GITHUB)], ["Comment", "Comment on this pull request"]);
});

test("the Send as menu says Review joins the pending review, or starts one", () => {
  assert.match(descriptionOf("review", IN_REVIEW, GITHUB), /^Joins your pending review/);
  assert.match(descriptionOf("review", BOTH, GITHUB), /^Starts a pending review/);
});

test("on a GitLab merge request the box names GitLab and the merge request, never GitHub", () => {
  const gitlab = wordsFor(repoSchema.parse("gitlab:gitlab.com/group/app"));
  assert.equal(placeholderOf("conversation", "comment", gitlab), "Comment on this merge request");
  assert.equal(placeholderOf("lines", "comment", gitlab), "Leave a comment on GitLab");
  assert.equal(placeholderOf("reply", "comment", gitlab), "Reply on GitLab");
  assert.equal(descriptionOf("comment", BOTH, gitlab), "Posts on GitLab now, for everyone.");
  assert.equal(descriptionOf("comment", BOTH, GITHUB), "Posts on GitHub now, for everyone.");
});

const GITLAB = wordsFor(repoSchema.parse("gitlab:gitlab.com/group/app"));
const DRAFTS: ViewerReview = { author: false, pendingReviewId: "drafts", events: ["COMMENT", "APPROVE"] };

test("on GitLab, with drafts pending, lines and replies can still post at once, or join the drafts", () => {
  const both = { kind: "both", reviewId: "drafts" };
  assert.deepEqual(boxActionsOf(LINES, DRAFTS, true, "gitlab"), both);
  assert.deepEqual(boxActionsOf(REPLY, DRAFTS, true, "gitlab"), both);
  assert.deepEqual(boxActionsOf(LINES, { ...DRAFTS, author: true }, true, "gitlab"), both);
  assert.deepEqual(boxActionsOf(CONVERSATION, DRAFTS, true, "gitlab"), { kind: "publish" });
  assert.deepEqual(boxActionsOf(LINES, REVIEWER, true, "gitlab"), { kind: "both", reviewId: null }, "with none pending, as on GitHub");
});

test("on GitLab, a box with drafts pending sends as Review until the reader picks, and Comment stays open", () => {
  const actions = boxActionsOf(LINES, DRAFTS, true, "gitlab");
  const options = sendOptionsOf("lines", actions, true, true, GITLAB);
  assert.deepEqual(shown(options), ["ask", "comment", "review"]);
  assert.equal(selectedOf(options, actions, null).mode, "review");
  assert.equal(selectedOf(options, actions, "comment").mode, "comment");
  assert.match(descriptionOf("review", actions, GITLAB), /^Joins your pending review/);
  const olderCommit = sendOptionsOf("lines", actions, true, false, GITLAB);
  assert.equal(reasonOf(olderCommit, "review"), "Your review takes comments on the MR's latest commit only. Refresh, then comment from the Changes tab.");
});


test("a reply box in a thread of GitLab drafts, opened by Quote or Ask, only asks: GitLab takes no reply there until the review is published", () => {
  const actions = boxActionsOf({ kind: "reply", thread: draftThread(true) }, DRAFTS, true, "gitlab");
  assert.deepEqual(actions, { kind: "none" });
  const options = sendOptionsOf("reply", actions, true, true, GITLAB);
  assert.deepEqual(shown(options), ["ask", "comment!", "review!"]);
  assert.equal(reasonOf(options, "comment"), "GitLab takes a reply in this thread once your review is published.");
  assert.equal(selectedOf(options, actions, "comment").mode, "ask", "a pick of Comment gives way to Ask");
  assert.equal(selectedOf(options, actions, "review").mode, "ask");
});

test("a published GitLab thread, and a thread of GitHub's pending review, take replies as before", () => {
  assert.deepEqual(boxActionsOf({ kind: "reply", thread: draftThread(false) }, DRAFTS, true, "gitlab"), { kind: "both", reviewId: "drafts" });
  assert.deepEqual(boxActionsOf({ kind: "reply", thread: draftThread(true) }, PENDING, true, "github"), { kind: "review", reviewId: "PRR_1" });
});
