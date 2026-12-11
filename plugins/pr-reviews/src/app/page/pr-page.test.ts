import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import { prReviewsContract } from "../../contract.ts";

// The PR page before its PR is read, and when that read fails: it names the PR in the words of the
// forge its link named, at once, and names no forge when an older link didn't say.
const { PrPage } = await import("./pr-page.tsx");

afterEach(cleanup);

const never = () => new Promise<never>(() => {});
const refuse = (message: string) => () => Promise.reject(new Error(message));

function renderPage(subPath: string, pullRequest: () => Promise<never>) {
  renderSlot({ component: PrPage }, { subPath }, { experimental_rpcContract: prReviewsContract, rpc: { pullRequest, recordVisit: async () => ({}) } });
}

test("a link to a GitLab merge request loads it as a merge request at once, and says so when it fails", async () => {
  renderPage("proj_app/2/gitlab", never);
  assert.ok(screen.getByText("Loading merge request…"), "on the first render");
  cleanup();

  renderPage("proj_app/2/gitlab", refuse("GitLab didn't answer in time. Try again."));
  assert.ok(await screen.findByText("Could not load this merge request: GitLab didn't answer in time. Try again."));
  assert.equal(screen.getAllByText(/^Could not load/).length, 1, "the failure shows once");
  assert.equal(screen.queryByText(/pull request/), null);
});

test("a link to a GitHub pull request loads it as it always did", async () => {
  renderPage("proj_app/2/github", never);
  assert.ok(screen.getByText("Loading pull request…"), "on the first render");
  cleanup();

  renderPage("proj_app/2/github", refuse("GitHub is down."));
  assert.ok(await screen.findByText("Could not load this pull request: GitHub is down."));
});

test("a link that names no forge loads with words that name none", async () => {
  renderPage("proj_app/2", never);
  assert.ok(screen.getByText("Loading…"), "on the first render");
  cleanup();

  renderPage("proj_app/2", refuse("That project has no GitHub remote."));
  assert.ok(await screen.findByText("Could not load this page: That project has no GitHub remote."));
  assert.equal(screen.queryByText(/pull request|merge request/), null);
});
