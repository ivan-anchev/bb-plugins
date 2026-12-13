import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import type { ReviewThread } from "../../comments/thread-schema.ts";
import { repoSchema } from "../../forge/repo.ts";

// Which threads offer Reply: GitHub takes a reply in a thread of the reader's pending review into
// that review, but a thread of GitLab drafts is no discussion until the review is published.
const { ReviewThreadCard } = await import("./review-thread.tsx");

afterEach(cleanup);

const COMMENT = { id: 1, url: "https://example.com/1", author: { login: "ivan.anchev23", bot: false }, body: "Why?" };

const thread = (id: string, pending: boolean): ReviewThread => ({
  id,
  path: "cart.js",
  resolvedBy: null,
  outdated: false,
  subject: { kind: "file" },
  comments: [{ ...COMMENT, ...(pending ? { createdAt: null, pending: true } : { createdAt: "2026-12-11T09:00:00Z", pending: false }) }],
});

const hasReply = (key: string, shown: ReviewThread) => {
  renderSlot({ component: ReviewThreadCard }, { thread: shown, atFile: null, repo: repoSchema.parse(key), prAuthor: "kakbemomche", box: null, onReply: () => {} });
  const offered = screen.queryByRole("button", { name: "Reply" }) !== null;
  cleanup();
  return offered;
};

test("a thread of GitLab drafts offers no Reply until it is published; published threads, and GitHub's pending ones, do", () => {
  assert.equal(hasReply("gitlab:gitlab.com/group/app", thread("draft_301", true)), false);
  assert.equal(hasReply("gitlab:gitlab.com/group/app", thread("6a9c1a", false)), true);
  assert.equal(hasReply("owner/name", thread("PRRT_1", true)), true);
  assert.equal(hasReply("owner/name", thread("PRRT_2", false)), true);
});
