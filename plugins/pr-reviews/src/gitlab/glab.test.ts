import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { repoSchema } from "../forge/repo.ts";

// What a user, a CI job or a checkout could set to loosen glab: each must lose to the plugin's pins.
Object.assign(process.env, {
  SKIP_TLS_VERIFY: "true",
  API_PROTOCOL: "http",
  GLAB_ENABLE_CI_AUTOLOGIN: "true",
  GITLAB_CI: "true",
  GLAB_SKIP_TLS_VERIFY: "true",
  GLAB_API_PROTOCOL: "http",
});

// A recording runner under runHostCommand: every process the plugin starts, with its argv, the env
// it gets and what it reads on stdin, answered by `answer`.
type Run = { command: string; args: string[]; env: Record<string, string | undefined>; stdin: string | null };
const runs: Run[] = [];
let answer: (run: Run) => unknown = () => assert.fail("no answer set");
mock.module("@get-bb/plugin-sdk/process", {
  namedExports: {
    experimental_hostToolchain: { environment: (env: Record<string, string | undefined>) => ({ ...env }) },
    experimental_execHostFile: (command: string, args: string[], options: { env: Record<string, string | undefined> }) => {
      const run: Run = { command, args, env: options.env, stdin: null };
      runs.push(run);
      const stdin = {
        on: () => stdin,
        end: (input: string) => void (run.stdin = input),
      };
      // why a microtask: the runner writes stdin after the call returns, and the answer may read it.
      const settled = Promise.resolve().then(() => ({ stdout: JSON.stringify(answer(run)), stderr: "" }));
      return Object.assign(settled, { child: { stdin } });
    },
  },
});
const { projectRepo } = await import("../forge/project-repo.ts");
const { forgeFor } = await import("../forge/forge.ts");

const HOST = "gitlab.example.com";
const REPO = repoSchema.parse(`gitlab:${HOST}/a/b/c`);
const NOW = Date.parse("2026-12-11T12:00:00Z");

const mr = (iid: number) => ({
  iid: String(iid),
  title: `MR ${iid}`,
  draft: false,
  state: "opened",
  updatedAt: "2026-12-10T09:00:00Z",
  mergedAt: null,
  closedAt: null,
  sourceBranch: `branch-${iid}`,
  targetBranch: "main",
  sourceProjectId: 1,
  targetProjectId: 1,
  sourceProject: { fullPath: "a/b/c" },
  author: { username: "reviewer" },
  headPipeline: null,
  reviewers: { nodes: [] },
});
const restMr = (iid: number) => ({ iid, title: `MR ${iid}`, author: { username: "author" }, updated_at: "2026-12-10T09:00:00Z", sha: "c".repeat(40) });

// glab's answer to each request the plugin makes: auth status, the two section searches, the
// stack-mates, and one REST page.
function answerOf({ args, stdin }: Run): unknown {
  if (args[0] === "auth") return { hosts: [{ host: HOST, state: "success" }] };
  if (args.includes("graphql")) {
    const { query } = JSON.parse(stdin ?? "{}");
    if (query.includes("project(fullPath")) return { data: { project: { open: { nodes: [mr(1)] }, merged: { nodes: [] } } } };
    const searches = query.includes("authoredOpen") ? { authoredOpen: { nodes: [mr(1)] }, authoredClosed: { nodes: [] }, authoredMerged: { nodes: [] } } : { review: { nodes: [] }, reviewMerged: { nodes: [] } };
    return { data: { currentUser: { username: "reviewer", ...searches } } };
  }
  return [restMr(1)];
}

const FORBIDDEN = ["-f", "-F", "--form", "--header", "--placeholder", "--paginate", "--show-token", "token"];

test("every glab call is pinned to verified HTTPS, asks only its host, builds its endpoint from encoded parts and sends bodies on stdin", async () => {
  runs.length = 0;
  answer = answerOf;

  assert.deepEqual(await projectRepo({ gitRemoteUrl: `git@${HOST}:a/b/c.git`, sources: [] }), { kind: "gitlab", repo: REPO });
  const inbox = await forgeFor(REPO).readInbox([REPO], NOW);
  await forgeFor(REPO).listOpenPrs(REPO);

  assert.deepEqual(inbox.found.map(({ section, pr }) => [section, pr.repo, pr.number]), [["authored", REPO, 1]]);
  const glabRuns = runs.filter((run) => run.command === "glab");
  assert.equal(glabRuns.length, runs.length, "only glab runs");
  assert.equal(glabRuns.length, 5, "auth status, two searches, the stack-mates and one REST page");

  for (const { args, env, stdin } of glabRuns) {
    assert.equal(env.GLAB_SKIP_TLS_VERIFY, "false");
    assert.equal(env.GLAB_API_PROTOCOL, "https");
    assert.equal(env.GLAB_ENABLE_CI_AUTOLOGIN, "false");

    const start = args.slice(0, 3).join(" ");
    assert.ok(start === `api --hostname ${HOST}` || args.join(" ") === `auth status --hostname ${HOST} --output json`, args.join(" "));
    for (const flag of FORBIDDEN) assert.ok(!args.includes(flag), `${flag} in ${args.join(" ")}`);

    if (args.includes("graphql")) {
      assert.deepEqual(args, ["api", "--hostname", HOST, "graphql", "--input", "-"]);
      const body = JSON.parse(stdin ?? "null");
      assert.equal(typeof body.query, "string");
      assert.equal(body.variables.projectPath, "a/b/c");
    } else {
      assert.equal(stdin, null);
    }
  }
  const rest = glabRuns.filter(({ args }) => args[0] === "api" && !args.includes("graphql"));
  assert.deepEqual(rest.map(({ args }) => args[3]), ["projects/a%2Fb%2Fc/merge_requests?state=opened&per_page=100&page=1"]);
});

test("a REST list is read page by page until a page holds fewer than 100, from URLs built here", async () => {
  runs.length = 0;
  const sizes = [100, 100, 37];
  let next = 1;
  answer = () => Array.from({ length: sizes.shift() ?? 0 }, () => restMr(next++));

  const prs = await forgeFor(REPO).listOpenPrs(REPO);

  assert.equal(prs.length, 237);
  assert.deepEqual(prs.at(-1)?.number, 237);
  const endpoints = runs.map(({ args }) => args[3] ?? "");
  assert.deepEqual(
    endpoints.map((endpoint) => new URLSearchParams(endpoint.split("?")[1]).get("page")),
    ["1", "2", "3"],
  );
  for (const { args } of runs) assert.ok(args.every((arg) => !arg.includes("://")), args.join(" "));
});
