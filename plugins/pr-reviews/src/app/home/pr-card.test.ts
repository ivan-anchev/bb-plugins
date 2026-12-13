import "../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, screen } from "@testing-library/react";
import { prReviewsContract, type InboxPr } from "../../contract.ts";
import { repoSchema } from "../../forge/repo.ts";

// The homepage card names each PR's repo as the sidebar does: GitHub's owner/name, a GitLab
// project's path, never the plugin's own repo key.
const { PrCard } = await import("./pr-card.tsx");

afterEach(cleanup);

const pr = (key: string, number: number, title: string): InboxPr => ({
  projectId: "proj",
  repo: repoSchema.parse(key),
  number,
  title,
  author: "kakbemomche",
  state: "OPEN",
  updatedAt: "2026-12-11T09:00:00Z",
  mergedAt: null,
  baseRefName: "main",
  headRefName: "feature",
  ciFailing: false,
  changesRequested: false,
  section: "review",
});

test("a GitLab merge request's row names its project path, and a GitHub PR's its owner/name", async () => {
  const items = [pr("gitlab:gitlab.com/test-group1121950/bb-pr-reviews-sandbox", 2, "Count quantity"), pr("ivan-anchev/bb-plugins", 40, "Add a forge seam")].map((each) => ({ kind: "pr" as const, pr: each, stack: null }));
  renderSlot({ component: PrCard }, {}, {
    experimental_rpcContract: prReviewsContract,
    rpc: { inbox: async () => ({ sections: [{ key: "review", count: 2, items }], unreadable: [] }), visits: async () => ({ visits: [] }) },
  });
  const [gitlab, github] = await screen.findAllByRole("button", { name: /Count quantity|Add a forge seam/ });
  assert.match(gitlab.textContent ?? "", /test-group1121950\/bb-pr-reviews-sandbox/);
  assert.doesNotMatch(gitlab.textContent ?? "", /gitlab:/);
  assert.match(github.textContent ?? "", /ivan-anchev\/bb-plugins/);
});
