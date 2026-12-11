import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { ForgeProject } from "../contract.ts";
import type { ForgePr, FoundPr } from "../forge/pr.ts";
import { parseRepo, repoSchema, type Repo } from "../forge/repo.ts";

// Each forge's inbox read stands in: it finds one PR in each repo it is asked about, or fails as its
// forge refused while `refusing` names it (GitHub, or a GitLab host).
const refusing = new Set<string>();
const asked: Repo[][] = [];
const readInbox = (forge: string) => async (repos: Repo[]): Promise<{ found: FoundPr[]; stackMates: ForgePr[] }> => {
  asked.push(repos);
  const parts = parseRepo(repos[0] ?? assert.fail("no repos"));
  const scope = parts.forge === "github" ? "github" : parts.host;
  if (refusing.has(scope)) throw new Refusal({ code: "invalid", message: `${forge} refused it` });
  return { found: repos.map((repo) => ({ section: "review", pr: pr(repo) })), stackMates: [] };
};
mock.module("../github/gh.ts", { namedExports: { readInbox: readInbox("GitHub") } });
mock.module("../gitlab/glab.ts", { namedExports: { readInbox: readInbox("GitLab") } });
const { readInboxes } = await import("./read-inbox.ts");

const pr = (repo: Repo): ForgePr => ({
  repo,
  number: 1,
  title: "A change",
  author: "someone",
  state: "OPEN",
  updatedAt: "2026-12-10T09:00:00Z",
  mergedAt: null,
  baseRefName: "main",
  headRefName: "change",
  ciFailing: false,
  changesRequested: false,
});

const project = (id: string, key: string): ForgeProject => ({ id, name: id, repo: repoSchema.parse(key) });
const PROJECTS = [
  project("plugins", "ivan-anchev/bb-plugins"),
  project("skills", "ivan-anchev/skills"),
  project("sandbox", "gitlab:gitlab.com/group/sandbox"),
  project("app", "gitlab:gitlab.example.com/frontend/app"),
  project("api", "gitlab:gitlab.example.com/backend/api"),
];
const NOW = Date.parse("2026-12-11T12:00:00Z");

test("GitHub is read once for all its repos, and each GitLab host once for its own", async () => {
  refusing.clear();
  asked.length = 0;
  await readInboxes(PROJECTS, NOW);
  assert.deepEqual(
    asked.map((repos) => repos.join(" ")).sort(),
    ["gitlab:gitlab.com/group/sandbox", "gitlab:gitlab.example.com/frontend/app gitlab:gitlab.example.com/backend/api", "ivan-anchev/bb-plugins ivan-anchev/skills"],
  );
});

test("a failing GitLab host's projects come back unreadable, with its refusal, while every other forge's rows fill", async () => {
  refusing.clear();
  refusing.add("gitlab.example.com");
  const read = await readInboxes(PROJECTS, NOW);
  assert.deepEqual(
    read.found.map(({ pr }) => pr.repo),
    ["ivan-anchev/bb-plugins", "ivan-anchev/skills", "gitlab:gitlab.com/group/sandbox"],
  );
  assert.deepEqual(read.unreadable, [
    { id: "app", name: "app", message: "GitLab refused it" },
    { id: "api", name: "api", message: "GitLab refused it" },
  ]);
});

test("a failing GitHub read fails the whole read, as it always has", async () => {
  refusing.clear();
  refusing.add("github");
  await assert.rejects(readInboxes(PROJECTS, NOW), (error) => error instanceof Refusal && error.message === "GitHub refused it");
});
