import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import type { ForgeComment, ReviewThread } from "../../comments/thread-schema.ts";
import type { TimelineItem } from "../../comments/timeline-schema.ts";
import { repoSchema } from "../../forge/repo.ts";
import { activityOf } from "./activity-fold.ts";

// The Summary's activity as a GitLab merge request's read draws it: GitLab's own lines, its
// comments, a bot's folded, and the reader's drafts, which have no time.
const { ActivityTimeline } = await import("./activity-timeline.tsx");

afterEach(cleanup);

const REPO = repoSchema.parse("gitlab:gitlab.com/group/app");
const PR = { author: "kakbemomche", createdAt: "2026-12-11T08:00:00Z", state: "OPEN" } as const;
const URL = "https://gitlab.com/group/app/-/merge_requests/5";

const comment = (id: number, login: string, bot: boolean, body: string): TimelineItem => ({
  kind: "comment",
  id: `note_${id}`,
  comment: { id, url: `${URL}#note_${id}`, author: { login, bot }, body, createdAt: "2026-12-11T09:00:00Z", pending: false },
});

function renderActivity(timeline: TimelineItem[]) {
  const parts = activityOf(PR, timeline, [], new Set());
  return renderSlot(
    { component: ActivityTimeline },
    { parts, repo: REPO, prAuthor: PR.author, prUrl: URL, changedPaths: new Set<string>(), onQuote: () => {}, onShowThread: () => {} },
  );
}

test("a system note is one activity line: its actor, then GitLab's Markdown as sent", () => {
  renderActivity([{ kind: "system", id: "note_1", actor: "ivan.anchev23", createdAt: "2026-12-11T09:00:00Z", body: "marked this merge request as **draft**" }]);

  const line = screen.getByText("ivan.anchev23", { exact: false }).closest("div") ?? assert.fail("no line");
  assert.equal(line.querySelector("article"), null, "a line, not a message");
  assert.match(line.textContent ?? "", /^ivan\.anchev23 marked this merge request as \*\*draft\*\* · /, "the body, unchanged, through bb's Markdown");
});

test("a relative link in GitLab's own line resolves against the merge request's page, only onto its host; others, images and the text stay as sent", async () => {
  const body = "added 1 commit\n\n[Compare with previous version](/group/app/-/merge_requests/5/diffs?diff_id=7&start_sha=abc)";
  const item: TimelineItem = { kind: "system", id: "note_2", actor: "ivan.anchev23", createdAt: "2026-12-11T09:00:00Z", body };
  renderActivity([item]);
  const markdown = screen.getByTestId("bb-markdown");
  assert.equal(markdown.textContent, body, "bb's Markdown is given GitLab's text unchanged");

  // bb's Markdown draws the links and images; the test double draws only the text, so draw them as bb does.
  const hrefs = [
    "/group/app/-/merge_requests/5/diffs?diff_id=7&start_sha=abc",
    "#note_9",
    "diffs?diff_id=7",
    "https://example.com/x",
    "//elsewhere.example/y",
    "\\\\elsewhere.example/z",
    " //elsewhere.example/w",
    "\\\\[bad",
  ];
  const linkTo = (href: string) => {
    const link = document.createElement("a");
    link.setAttribute("href", href);
    link.textContent = "link";
    return link;
  };
  const image = document.createElement("img");
  image.setAttribute("src", "/uploads/a.png");
  markdown.replaceChildren(...hrefs.map(linkTo), image);
  await new Promise(setImmediate);

  assert.deepEqual(
    [...markdown.querySelectorAll("a")].map((link) => link.getAttribute("href")),
    [
      "https://gitlab.com/group/app/-/merge_requests/5/diffs?diff_id=7&start_sha=abc",
      `${URL}#note_9`,
      "https://gitlab.com/group/app/-/merge_requests/diffs?diff_id=7",
      "https://example.com/x",
      "//elsewhere.example/y",
      "\\\\elsewhere.example/z",
      " //elsewhere.example/w",
      "\\\\[bad",
    ],
    "root- and page-relative links resolve; links to elsewhere, ones the parser reads as elsewhere, and unreadable ones stay",
  );
  assert.equal(markdown.querySelector("img")?.getAttribute("src"), "/uploads/a.png");
  assert.equal(item.body, body);
});

test("a bot's note folds, as a GitHub app's does; a person's doesn't", () => {
  renderActivity([comment(1, "review-bot", true, "Generated review."), comment(2, "kakbemomche", false, "A person's comment.")]);

  const [bot, person] = screen.getAllByRole("article");
  assert.ok(bot.textContent?.includes("bot"), "marked as a bot");
  assert.ok(bot.querySelector(".max-h-\\[3lh\\]")?.textContent?.includes("Generated review."), "its body is folded");
  assert.equal(person.querySelector(".max-h-\\[3lh\\]"), null, "a person's body is whole");
  assert.equal(person.textContent?.includes("bot"), false);
});

test("a draft with no time shows as Pending, with no time", () => {
  const draft: ForgeComment = { id: 3, url: URL, author: { login: "ivan.anchev23", bot: false }, body: "Pending conversation comment.", createdAt: null, pending: true };
  renderActivity([{ kind: "comment", id: "draft_3", comment: draft }]);

  const article = screen.getByRole("article");
  assert.ok(article.textContent?.includes("Pending"));
  assert.equal(article.querySelector("time"), null);
});

test("a thread whose file has left the diff shows whole in the activity: where it was, that it is outdated, and its pending reply", () => {
  const thread: ReviewThread = {
    id: "186527cc",
    path: "notes.md",
    resolvedBy: null,
    outdated: true,
    subject: { kind: "lines", anchors: [{ commit: "a".repeat(40), start: null, end: { side: "new", line: 6 } }], excerpt: [] },
    comments: [
      { id: 7, url: `${URL}#note_7`, author: { login: "ivan.anchev23", bot: false }, body: "Why four?", createdAt: "2026-12-11T09:00:00Z", pending: false },
      { id: 8, url: `${URL}#note_8`, author: { login: "kakbemomche", bot: false }, body: "It counts.", createdAt: "2026-12-11T09:05:00Z", pending: false },
      { id: 9, url: URL, author: { login: "ivan.anchev23", bot: false }, body: "Pending reply.", createdAt: null, pending: true },
    ],
  };
  renderSlot(
    { component: ActivityTimeline },
    { parts: activityOf(PR, [], [thread], new Set(["cart.js"])), repo: REPO, prAuthor: PR.author, prUrl: URL, changedPaths: new Set(["cart.js"]), onQuote: () => {}, onShowThread: () => {} },
  );

  const [first, ...replies] = screen.getAllByRole("article");
  assert.match(first.previousElementSibling?.textContent ?? "", /^On\s*notes\.md:6\s*· not in this diff · outdated$/, "a line over the thread says where it is");
  assert.deepEqual(
    [first, ...replies].map((article) => article.querySelector(".bg-surface-recessed")?.textContent),
    ["Why four?", "It counts.", "Pending reply."],
  );
  assert.ok(replies[1].textContent?.includes("Pending"));
});
