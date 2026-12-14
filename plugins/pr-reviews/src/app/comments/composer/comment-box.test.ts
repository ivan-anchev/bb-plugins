import "../../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { PrComments } from "../../../comments/timeline-schema.ts";
import type { ReviewThread } from "../../../comments/thread-schema.ts";
import { prReviewsContract, type PrDetail } from "../../../contract.ts";
import { repoSchema } from "../../../forge/repo.ts";

// The reply box a Quote or Ask about this opens in a thread of the reader's GitLab drafts: GitLab
// takes no reply there until the review is published, so the box asks, and nothing else can send.
const { CommentBox } = await import("./comment-box.tsx");

afterEach(cleanup);

const REPO = repoSchema.parse("gitlab:gitlab.com/group/app");
const HEAD = "a".repeat(40);
const URL = "https://gitlab.com/group/app/-/merge_requests/5";

const THREAD: ReviewThread = {
  id: "draft_301",
  path: "cart.js",
  resolvedBy: null,
  outdated: false,
  subject: { kind: "file" },
  comments: [{ id: 301, url: URL, author: { login: "ivan.anchev23", bot: false }, body: "Why?", createdAt: null, pending: true }],
};

const PR: PrDetail = {
  number: 5,
  title: "Count quantity",
  author: "kakbemomche",
  updatedAt: "2026-12-11T09:00:00Z",
  headSha: HEAD,
  createdAt: "2026-12-11T08:00:00Z",
  body: "",
  url: URL,
  headRefName: "feature-a",
  baseRefName: "main",
  state: "OPEN",
  commits: [HEAD],
  additions: 1,
  deletions: 0,
  checks: [],
  reviewers: [],
  labels: [],
  mergeMethods: [],
  conflicting: false,
};

const COMMENTS: PrComments = { threads: [THREAD], timeline: [], changedPaths: ["cart.js"], viewer: { author: false, pendingReviewId: "drafts:301", events: ["COMMENT", "APPROVE"] } };

test("a reply box in a thread of GitLab drafts, a pending review open, sends as Ask and never as a reply", async () => {
  const sent: string[] = [];
  renderSlot(
    { component: CommentBox },
    {
      subject: { kind: "reply", thread: THREAD },
      head: { projectId: "proj_app", number: 5, headSha: HEAD },
      stage: { kind: "writing", sent: null },
      takeFocus: false,
      draft: "> Why?\n\nBecause.",
      onDraft: () => {},
      onSettled: () => {},
      onClose: () => {},
    },
    {
      experimental_rpcContract: prReviewsContract,
      rpc: {
        pullRequest: async () => ({ repo: REPO, pr: PR, review: { kind: "no-guide", threadId: "thr_review", idleSince: 0 } }),
        comments: async () => COMMENTS,
        replyToThread: async () => void sent.push("reply"),
        addReplyToReview: async () => void sent.push("draft reply"),
        askAboutGitHubThread: async () => void sent.push("ask"),
      },
    },
  );
  const send = await screen.findByRole("button", { name: /^Ask the agent/ });
  assert.equal(screen.queryByRole("button", { name: /^(Reply|Add to review)/ }), null, "the box offers no way to reply");
  fireEvent.click(send);
  await waitFor(() => assert.deepEqual(sent, ["ask"]));
});
