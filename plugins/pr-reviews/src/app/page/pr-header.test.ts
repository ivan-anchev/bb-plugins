import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createRef } from "react";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import { prReviewsContract, type PrDetail } from "../../contract.ts";
import { repoSchema } from "../../forge/repo.ts";

// The PR header in each forge's words: where the PR is, its number as the forge writes it, and the
// link to it there. Merge shows only for a method the forge merges by from here.
const { PrHeader } = await import("./pr-header.tsx");
const { MergeButton } = await import("./merge-button.tsx");

afterEach(cleanup);

const PR: PrDetail = {
  number: 12,
  title: "Add count",
  author: "kakbemomche",
  updatedAt: "2026-12-11T08:30:21Z",
  createdAt: "2026-12-11T08:30:20Z",
  headSha: "a".repeat(40),
  body: "",
  url: "https://gitlab.com/group/app/-/merge_requests/12",
  headRefName: "feature-b",
  baseRefName: "feature-a",
  state: "OPEN",
  commits: ["a".repeat(40)],
  additions: 2,
  deletions: 0,
  checks: [],
  reviewers: [],
  labels: [],
  mergeMethods: [],
  conflicting: false,
};

const TARGET = { projectId: "proj_app", number: 12 };

// The comments read refuses, so Review has nothing to show.
const rpc = { comments: () => Promise.reject(new Error("This is not built for GitLab yet.")) };

function renderHeader(key: string, pr: PrDetail) {
  return renderSlot(
    { component: PrHeader },
    { target: TARGET, repo: repoSchema.parse(key), pr, hasReviewThread: false, title: createRef<HTMLHeadingElement>() },
    { experimental_rpcContract: prReviewsContract, rpc },
  );
}

test("a GitLab merge request's header names its project, !12 and GitLab, and fetches nothing from github.com", () => {
  const view = renderHeader("gitlab:gitlab.com/group/app", PR);
  const bar = view.container.querySelector(".pr-pane-header");
  assert.match(bar?.textContent ?? "", /group\/app !12/);
  assert.doesNotMatch(bar?.textContent ?? "", /#12/);
  assert.equal(screen.getByRole("link", { name: "Open on GitLab" }).getAttribute("href"), PR.url);
  assert.equal(screen.queryByRole("link", { name: "Open on GitHub" }), null);
  assert.doesNotMatch(view.container.innerHTML, /github\.com/);
});

test("a GitHub pull request's header names its repo, #12 and GitHub, as it always did", () => {
  const url = "https://github.com/ivan-anchev/bb-plugins/pull/12";
  const view = renderHeader("ivan-anchev/bb-plugins", { ...PR, url });
  assert.match(view.container.querySelector(".pr-pane-header")?.textContent ?? "", /ivan-anchev\/bb-plugins #12/);
  assert.equal(screen.getByRole("link", { name: "Open on GitHub" }).getAttribute("href"), url);
});

const renderMerge = (pr: PrDetail) =>
  renderSlot({ component: MergeButton }, { target: { ...TARGET, repo: repoSchema.parse("gitlab:gitlab.com/group/app") }, pr, focusAfter: createRef<HTMLElement>() }, { experimental_rpcContract: prReviewsContract, rpc: {} });

test("Merge renders nothing for a PR with no merge method, as every GitLab merge request has", () => {
  assert.equal(renderMerge(PR).container.innerHTML, "");
});

test("Merge renders for an open PR whose repo allows a method", () => {
  renderMerge({ ...PR, mergeMethods: ["squash"] });
  assert.ok(screen.getByRole("button", { name: /Squash and merge/ }));
});
