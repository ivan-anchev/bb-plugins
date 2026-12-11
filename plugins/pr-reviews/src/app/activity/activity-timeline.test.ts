import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import type { ForgeComment } from "../../comments/thread-schema.ts";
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
  const parts = activityOf(PR, timeline, []);
  return renderSlot(
    { component: ActivityTimeline },
    { parts, repo: REPO, prAuthor: PR.author, changedPaths: new Set<string>(), onQuote: () => {}, onShowThread: () => {} },
  );
}

test("a system note is one activity line: its actor, then GitLab's Markdown as sent", () => {
  renderActivity([{ kind: "system", id: "note_1", actor: "ivan.anchev23", createdAt: "2026-12-11T09:00:00Z", body: "marked this merge request as **draft**" }]);

  const line = screen.getByText("ivan.anchev23", { exact: false }).closest("div") ?? assert.fail("no line");
  assert.equal(line.querySelector("article"), null, "a line, not a message");
  assert.match(line.textContent ?? "", /^ivan\.anchev23 marked this merge request as \*\*draft\*\* · /, "the body, unchanged, through bb's Markdown");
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
