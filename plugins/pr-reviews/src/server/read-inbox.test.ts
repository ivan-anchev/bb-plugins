import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { ForgeProject } from "../contract.ts";
import * as hostCommand from "../forge/host-command.ts";
import type { ForgePr, FoundPr } from "../forge/pr.ts";
import { repoSchema, type Repo } from "../forge/repo.ts";

// GitHub's read stands in: it finds one PR in each repo, or fails as GitHub refused while
// `githubRefuses` is set.
let githubRefuses = false;
const githubAsked: Repo[][] = [];
mock.module("../github/gh.ts", {
  namedExports: {
    readInbox: async (repos: Repo[]): Promise<{ found: FoundPr[]; stackMates: ForgePr[] }> => {
      githubAsked.push(repos);
      if (githubRefuses) throw new Refusal({ code: "invalid", message: "GitHub refused it" });
      return { found: repos.map((repo) => ({ section: "review", pr: pr(repo) })), stackMates: [] };
    },
  },
});

// GitLab's read is the real adapter, over a fake glab whose answer each host sets: gitlab.com answers
// as GitLab does, with one authored merge request; the others fail as a host can.
const failed = (fields: object) => Object.assign(new Error("Command failed"), fields);
const GITLAB_HOSTS: Record<string, (query: string) => string> = {
  "gitlab.com": (query) => JSON.stringify(gitlabAnswer(query)),
  "refusing.example.com": () => {
    throw failed({ code: 1, stdout: '{"message":"403 Forbidden"}', stderr: "glab: 403 Forbidden (HTTP 403)\n" });
  },
  "maintenance.example.com": () => "<!DOCTYPE html><html><body>GitLab is down for maintenance</body></html>",
  "changed.example.com": () => JSON.stringify({ data: { currentUser: null } }),
};
const glabAsked: string[] = [];
mock.module("../forge/host-command.ts", {
  namedExports: {
    ...hostCommand,
    runGlab: async (_subcommand: string[], host: string, _args: string[], input?: string) => {
      glabAsked.push(host);
      const answer = GITLAB_HOSTS[host] ?? assert.fail(`no fake glab for ${host}`);
      return answer(JSON.parse(input ?? "{}").query);
    },
  },
});
const { readInboxes } = await import("./read-inbox.ts");

// Each read the query names answers with a last page: the reader's open merge requests hold one.
function gitlabAnswer(query: string) {
  const aliases = [...query.matchAll(/(\w+): (?:authoredMergeRequests|reviewRequestedMergeRequests|mergeRequests)\(/g)].map(([, alias = ""]) => alias);
  const page = (alias: string) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes: alias === "authoredOpen" || alias === "open" ? [mergeRequest] : [] });
  const reads = Object.fromEntries(aliases.map((alias) => [alias, page(alias)]));
  return query.includes("currentUser") ? { data: { currentUser: { username: "reader", ...reads } } } : { data: { project: reads } };
}

const mergeRequest = {
  iid: "1",
  title: "A change",
  draft: false,
  state: "opened",
  updatedAt: "2026-12-10T09:00:00Z",
  mergedAt: null,
  closedAt: null,
  sourceBranch: "change",
  targetBranch: "main",
  sourceProjectId: 1,
  targetProjectId: 1,
  sourceProject: { fullPath: "group/sandbox" },
  author: { username: "reader" },
  headPipeline: null,
  reviewers: { nodes: [] },
};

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
const GITHUB = [project("plugins", "ivan-anchev/bb-plugins"), project("skills", "ivan-anchev/skills")];
const SANDBOX = project("sandbox", "gitlab:gitlab.com/group/sandbox");
const NOW = Date.parse("2026-12-11T12:00:00Z");

test("GitHub is read once for all its repos, and each GitLab host once for its own", async () => {
  githubRefuses = false;
  githubAsked.length = 0;
  glabAsked.length = 0;
  await readInboxes([...GITHUB, SANDBOX, project("app", "gitlab:refusing.example.com/frontend/app"), project("api", "gitlab:refusing.example.com/backend/api")], NOW);
  assert.deepEqual(githubAsked, [["ivan-anchev/bb-plugins", "ivan-anchev/skills"]]);
  assert.deepEqual([...new Set(glabAsked)].sort(), ["gitlab.com", "refusing.example.com"]);
});

test("a GitLab host that refuses, or answers with something unreadable, lists its projects as unreadable while every other forge's rows fill", async () => {
  githubRefuses = false;
  const failing = [
    project("app", "gitlab:refusing.example.com/frontend/app"),
    project("api", "gitlab:refusing.example.com/backend/api"),
    project("down", "gitlab:maintenance.example.com/group/down"),
    project("changed", "gitlab:changed.example.com/group/changed"),
  ];

  const read = await readInboxes([...GITHUB, SANDBOX, ...failing], NOW);

  assert.deepEqual(
    read.found.map(({ pr }) => pr.repo),
    ["ivan-anchev/bb-plugins", "ivan-anchev/skills", "gitlab:gitlab.com/group/sandbox"],
  );
  assert.deepEqual(read.unreadable, [
    { id: "app", name: "app", message: "403 Forbidden" },
    { id: "api", name: "api", message: "403 Forbidden" },
    { id: "down", name: "down", message: "GitLab at maintenance.example.com answered with something PR Reviews can't read: it isn't JSON." },
    {
      id: "changed",
      name: "changed",
      message: "GitLab at changed.example.com answered with something PR Reviews can't read: data.currentUser: Invalid input: expected object, received null.",
    },
  ]);
});

test("a failing GitHub read fails the whole read, as it always has", async () => {
  githubRefuses = true;
  await assert.rejects(readInboxes([...GITHUB, SANDBOX], NOW), (error) => error instanceof Refusal && error.message === "GitHub refused it");
});
