import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { repoSchema } from "../forge/repo.ts";

const HOST = "gitlab.example.com";

// What a user, a CI job or a checkout could set to loosen glab or point it elsewhere: each must lose
// to the plugin's pins.
Object.assign(process.env, {
  SKIP_TLS_VERIFY: "true",
  API_PROTOCOL: "http",
  GLAB_ENABLE_CI_AUTOLOGIN: "true",
  GITLAB_CI: "true",
  GLAB_SKIP_TLS_VERIFY: "true",
  GLAB_API_PROTOCOL: "http",
  GITLAB_API_HOST: "elsewhere.example.net",
});

// A recording runner under runGlab: every process the plugin starts, with its argv, the env it gets
// and what it reads on stdin, answered by `answer`.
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
      // why a microtask: the runner writes stdin after the call returns, and the answer reads it.
      const settled = Promise.resolve().then(() => ({ stdout: JSON.stringify(answer(run)), stderr: "" }));
      return Object.assign(settled, { child: { stdin } });
    },
  },
});
const { projectRepo } = await import("../forge/project/project-repo.ts");
const { forgeFor } = await import("../forge/forge.ts");

const REPO = repoSchema.parse(`gitlab:${HOST}/a/b/c`);
const NOW = Date.parse("2026-12-11T12:00:00Z");
const READER = "reader";

type State = "opened" | "locked" | "closed" | "merged";
type FakeMr = { iid: number; state: State; author: string; reviewers: string[] };

const node = ({ iid, state, author, reviewers }: FakeMr) => ({
  iid: String(iid),
  title: `MR ${iid}`,
  draft: false,
  state,
  updatedAt: "2026-12-10T09:00:00Z",
  mergedAt: state === "merged" ? "2026-12-10T09:00:00Z" : null,
  closedAt: null,
  sourceBranch: `branch-${iid}`,
  targetBranch: "main",
  sourceProjectId: 1,
  targetProjectId: 1,
  sourceProject: { fullPath: "a/b/c" },
  author: { username: author },
  headPipeline: null,
  reviewers: { nodes: reviewers.map(() => ({ mergeRequestInteraction: { reviewState: "UNREVIEWED" } })) },
});

/**
 * A fake GitLab GraphQL endpoint over `mrs`: each aliased read in the query answers with the merge
 * requests its field and `state:` select, `first` at a time from `after`, as GitLab pages them.
 */
function fakeGraphql(mrs: FakeMr[], { query, variables }: { query: string; variables: Record<string, string> }) {
  const reads = [...query.matchAll(/(\w+): (authoredMergeRequests|reviewRequestedMergeRequests|mergeRequests)\(([^)]*)\)/g)];
  const answered = Object.fromEntries(
    reads.map(([, alias = "", field, args = ""]) => {
      const state = /state: (\w+)/.exec(args)?.[1];
      const first = Number(/first: (\d+)/.exec(args)?.[1]);
      const from = args.includes("after: $after") ? Number(variables.after) : 0;
      const selected = mrs.filter((mr) => mr.state === state && (field === "mergeRequests" || (field === "authoredMergeRequests" ? mr.author === READER : mr.reviewers.includes(READER))));
      const page = selected.slice(from, from + first);
      const more = from + first < selected.length;
      return [alias, { pageInfo: { hasNextPage: more, endCursor: more ? String(from + first) : null }, nodes: page.map(node) }];
    }),
  );
  return query.includes("currentUser") ? { data: { currentUser: { username: READER, ...answered } } } : { data: { project: answered } };
}

const restMr = (iid: number) => ({ iid, title: `MR ${iid}`, author: { username: "author" }, updated_at: "2026-12-10T09:00:00Z", sha: "c".repeat(40) });

// glab's answer to each request: auth status, GraphQL over `mrs`, and one REST page.
const glabOver = (mrs: FakeMr[]) => ({ args, stdin }: Run): unknown => {
  if (args[0] === "auth") return { hosts: [{ host: HOST, state: "success" }] };
  if (args.includes("graphql")) return fakeGraphql(mrs, JSON.parse(stdin ?? "{}"));
  return [restMr(1)];
};

const FORBIDDEN = ["-f", "-F", "--form", "--header", "--placeholder", "--paginate", "--show-token", "token"];

test("every glab call is pinned to verified HTTPS on its own host, builds its endpoint from encoded parts and sends bodies on stdin", async () => {
  runs.length = 0;
  answer = glabOver([{ iid: 1, state: "opened", author: READER, reviewers: [] }]);

  assert.deepEqual(await projectRepo({ gitRemoteUrl: `git@${HOST}:a/b/c.git`, sources: [] }), { kind: "gitlab", repo: REPO });
  const inbox = await forgeFor(REPO).readInbox([REPO], NOW);
  await forgeFor(REPO).listOpenPrs(REPO);

  assert.deepEqual(inbox.found.map(({ section, pr }) => [section, pr.repo, pr.number]), [["authored", REPO, 1]]);
  assert.ok(runs.every((run) => run.command === "glab"), "only glab runs");

  for (const { args, env, stdin } of runs) {
    assert.equal(env.GLAB_SKIP_TLS_VERIFY, "false");
    assert.equal(env.GLAB_API_PROTOCOL, "https");
    assert.equal(env.GLAB_ENABLE_CI_AUTOLOGIN, "false");
    assert.equal(env.GITLAB_API_HOST, HOST);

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
  const rest = runs.filter(({ args }) => args[0] === "api" && !args.includes("graphql"));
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

test("each search and the stack-mates are read to their last page, open and locked merge requests both", async () => {
  runs.length = 0;
  const authoredOpen = Array.from({ length: 230 }, (_, index): FakeMr => ({ iid: index + 1, state: "opened", author: READER, reviewers: [] }));
  const lockedForReview: FakeMr = { iid: 500, state: "locked", author: "someone", reviewers: [READER] };
  answer = glabOver([...authoredOpen, lockedForReview]);

  const { found, stackMates } = await forgeFor(REPO).readInbox([REPO], NOW);

  assert.equal(found.filter(({ section }) => section === "authored").length, 230);
  assert.deepEqual(found.filter(({ section }) => section === "review").map(({ pr }) => [pr.number, pr.state]), [[500, "OPEN"]]);
  assert.equal(new Set(stackMates.map((pr) => pr.number)).size, 231);
  const cursors = runs.map(({ stdin }) => JSON.parse(stdin ?? "{}").variables?.after).filter((after) => after !== undefined);
  assert.deepEqual(cursors, ["100", "200", "100", "200"], "two later pages of the authored search, then of the project's open merge requests");
});

test("a page that says more follow but gives no cursor is refused, not read as the last", async () => {
  const noCursor = { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] };
  answer = ({ stdin }) => {
    const { query } = JSON.parse(stdin ?? "{}");
    const aliases = [...query.matchAll(/(\w+): authoredMergeRequests|(\w+): reviewRequestedMergeRequests/g)].map(([, authored, review]) => authored ?? review);
    return { data: { currentUser: { username: READER, ...Object.fromEntries(aliases.map((alias) => [alias, noCursor])) } } };
  };

  await assert.rejects(
    forgeFor(REPO).readInbox([REPO], NOW),
    (error) => error instanceof Refusal && /^GitLab at gitlab\.example\.com answered with something PR Reviews can't read: .*more pages follow, but no cursor says where/.test(error.message),
  );
});
