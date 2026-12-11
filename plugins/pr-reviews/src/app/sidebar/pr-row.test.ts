import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import type { InboxPr } from "../../contract.ts";
import { repoSchema } from "../../forge/repo.ts";

// A sidebar row's words for a screen reader name a stacked PR in its forge's words.
const { ListedRow } = await import("./pr-row.tsx");

afterEach(cleanup);

const pr = (repo: string): InboxPr => ({
  projectId: "proj_app",
  repo: repoSchema.parse(repo),
  number: 3,
  title: "Add count",
  author: "kakbemomche",
  state: "OPEN",
  updatedAt: "2026-12-11T08:00:00Z",
  mergedAt: null,
  baseRefName: "feature-a",
  headRefName: "feature-b",
  ciFailing: false,
  changesRequested: false,
  section: "review",
});

for (const [repo, said] of [["gitlab:gitlab.com/group/app", "stacked MR 2 of 2"], ["ivan-anchev/bb-plugins", "stacked PR 2 of 2"]]) {
  test(`a stacked row on ${repo} says "${said}"`, () => {
    renderSlot({ component: ListedRow }, { pr: pr(repo), current: false, onOpen: () => {}, attention: null, stack: { index: 2, size: 2 } });
    assert.match(screen.getByRole("button").textContent ?? "", new RegExp(`, ${said},`));
  });
}
