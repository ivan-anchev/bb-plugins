import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { repoSchema } from "./repo.ts";

// Every process a forge starts, recorded where the runner hands it to bb, so the argv is the one
// the real runner built; each is answered with its forge's fixture response.
const commands: string[][] = [];
const answers = new Map<string, unknown>();
mock.module("@get-bb/plugin-sdk/process", {
  namedExports: {
    experimental_hostToolchain: { environment: (env: Record<string, string | undefined>) => ({ ...env }) },
    experimental_execHostFile: (command: string, args: string[]) => {
      commands.push([command, ...args]);
      const answer = answers.get(command);
      if (answer === undefined) assert.fail(`no fixture for ${command}`);
      const settled = answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ stdout: JSON.stringify(answer), stderr: "" });
      return Object.assign(settled, { child: { stdin: null } });
    },
  },
});
const { forgeFor } = await import("./forge.ts");

test("a GitHub key's open PRs are read with gh pr list and parsed into summaries", async () => {
  commands.length = 0;
  answers.set("gh", [{ number: 40, title: "Add a forge seam", author: { login: "ivan" }, updatedAt: "2026-12-10T09:00:00Z", headRefOid: "a".repeat(40) }]);
  const repo = repoSchema.parse("ivan-anchev/bb-plugins");

  const prs = await forgeFor(repo).listOpenPrs(repo);

  assert.deepEqual(commands, [["gh", "pr", "list", "-R", "ivan-anchev/bb-plugins", "--state", "open", "--limit", "200", "--json", "number,title,author,updatedAt,headRefOid"]]);
  assert.deepEqual(prs, [{ number: 40, title: "Add a forge seam", author: "ivan", updatedAt: "2026-12-10T09:00:00Z", headSha: "a".repeat(40) }]);
});

test("a GitLab key's open merge requests are read with glab api on its host and parsed into summaries", async () => {
  commands.length = 0;
  answers.set("glab", [{ iid: 7, title: "Count quantity", author: { username: "kakbemomche" }, updated_at: "2026-12-10T10:00:00Z", sha: "b".repeat(40) }]);
  const repo = repoSchema.parse("gitlab:gitlab.example.com/group/sub/project");

  const prs = await forgeFor(repo).listOpenPrs(repo);

  assert.deepEqual(commands, [["glab", "api", "--hostname", "gitlab.example.com", "projects/group%2Fsub%2Fproject/merge_requests?state=opened&per_page=100&page=1"]]);
  assert.deepEqual(prs, [{ number: 7, title: "Count quantity", author: "kakbemomche", updatedAt: "2026-12-10T10:00:00Z", headSha: "b".repeat(40) }]);
});

test("a GitLab write refuses as not built yet, before any command runs", async () => {
  commands.length = 0;
  const repo = repoSchema.parse("gitlab:gitlab.example.com/group/project");
  await assert.rejects(
    forgeFor(repo).postConversationComment(repo, 7, "Looks good"),
    (error) => error instanceof Refusal && error.code === "invalid" && error.message === "This is not built for GitLab yet.",
  );
  assert.deepEqual(commands, []);
});

test("a GitLab merge refuses, since merging stays on GitLab, before any command runs", async () => {
  commands.length = 0;
  const repo = repoSchema.parse("gitlab:gitlab.example.com/group/project");
  await assert.rejects(forgeFor(repo).mergePr(repo, 7, "merge", "b".repeat(40)), (error) => error instanceof Refusal && error.message === "Merge this on GitLab.");
  assert.deepEqual(commands, []);
});

test("a failed fetch of a PR's commits names it in its forge's words", async () => {
  answers.set("git", Object.assign(new Error("git fetch failed"), { code: 128, stderr: "fatal: remote error: upload-pack: not our ref\n" }));
  const commits = { headSha: "a".repeat(40), baseSha: "b".repeat(40) };
  for (const [key, named] of [["ivan-anchev/bb-plugins", "PR #7"], ["gitlab:gitlab.example.com/group/project", "MR !7"]]) {
    const repo = repoSchema.parse(key);
    await assert.rejects(
      forgeFor(repo).fetchPrCommits("/checkout", 7, commits),
      (error) => error instanceof Refusal && error.message === `Could not fetch ${named}'s commits: fatal: remote error: upload-pack: not our ref`,
    );
  }
});
