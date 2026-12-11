import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import { prReviewsContract } from "../../contract.ts";
import { repoSchema, type Repo } from "../../forge/repo.ts";

// The PR page before its PR is read, and when that read fails: it names the PR in its forge's
// words, which the project's repo gives before the PR does.
const { PrPage } = await import("./pr-page.tsx");

afterEach(cleanup);

const never = () => new Promise<never>(() => {});
const refuse = (message: string) => () => Promise.reject(new Error(message));

function renderPage(projectRepo: () => Promise<{ repo: Repo }>, pullRequest: () => Promise<never>) {
  renderSlot({ component: PrPage }, { subPath: "proj_app/2" }, { experimental_rpcContract: prReviewsContract, rpc: { projectRepo, pullRequest, recordVisit: async () => ({}) } });
}

const GITLAB = async () => ({ repo: repoSchema.parse("gitlab:gitlab.com/group/app") });
const GITHUB = async () => ({ repo: repoSchema.parse("ivan-anchev/bb-plugins") });

test("a GitLab merge request loads, and fails to load, as a merge request", async () => {
  renderPage(GITLAB, never);
  assert.ok(await screen.findByText("Loading merge request…"));
  cleanup();

  renderPage(GITLAB, refuse("GitLab didn't answer in time. Try again."));
  assert.ok(await screen.findByText("Could not load this merge request: GitLab didn't answer in time. Try again."));
  assert.equal(screen.queryByText(/pull request/), null);
});

test("a GitHub pull request loads, and fails to load, as it always did", async () => {
  renderPage(GITHUB, never);
  assert.ok(await screen.findByText("Loading pull request…"));
  cleanup();

  renderPage(GITHUB, refuse("GitHub is down."));
  assert.ok(await screen.findByText("Could not load this pull request: GitHub is down."));
});

test("a project whose repo can't be read says so once, naming no forge's word for a PR", async () => {
  renderPage(refuse("That project has no GitHub remote."), refuse("That project has no GitHub remote."));
  assert.ok(await screen.findByText("Could not load this project's repo: That project has no GitHub remote."));
  assert.equal(screen.queryByText(/pull request|merge request/), null);
});
