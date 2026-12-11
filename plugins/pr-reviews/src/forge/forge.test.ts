import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { repoSchema } from "./repo.ts";

// Every command a forge runs goes through runHostCommand (gh) or runGlab (glab): here each records
// the command and answers with the forge's fixture response for it.
const commands: string[][] = [];
const answers = new Map<string, unknown>();
const ran = async (command: string, args: string[]) => {
  commands.push([command, ...args]);
  const answer = answers.get(command);
  if (answer === undefined) assert.fail(`no fixture for ${command}`);
  return JSON.stringify(answer);
};
mock.module("./host-command.ts", {
  namedExports: {
    runHostCommand: ran,
    runGlab: (subcommand: string[], host: string, args: string[]) => ran("glab", [...subcommand, "--hostname", host, ...args]),
    parseHostCommandFailure: () => assert.fail("no command fails here"),
    firstLine: () => assert.fail("no command fails here"),
    jsonOrNull: () => assert.fail("no command fails here"),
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

test("a GitLab operation past the sidebar's reads refuses as not built yet, before any command runs", async () => {
  commands.length = 0;
  const repo = repoSchema.parse("gitlab:gitlab.example.com/group/project");
  await assert.rejects(
    forgeFor(repo).viewPr(repo, 7),
    (error) => error instanceof Refusal && error.code === "invalid" && error.message === "This is not built for GitLab yet.",
  );
  assert.deepEqual(commands, []);
});
