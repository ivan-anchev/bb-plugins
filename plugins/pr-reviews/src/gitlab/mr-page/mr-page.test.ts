import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { repoSchema } from "../../forge/repo.ts";

// A merge request's page, diff and files as the GitLab adapter reads them, through a fake glab that
// records each run and answers it as gitlab.com does: JSON for the API, the bytes themselves for a
// raw diff or file.
type Run = { args: string[]; stdin: string | null };
const runs: Run[] = [];
let answer: (run: Run) => unknown = () => assert.fail("no answer set");
mock.module("@get-bb/plugin-sdk/process", {
  namedExports: {
    experimental_hostToolchain: { environment: (env: Record<string, string | undefined>) => ({ ...env }) },
    experimental_execHostFile: (command: string, args: string[]) => {
      assert.equal(command, "glab");
      const run: Run = { args, stdin: null };
      runs.push(run);
      const stdin = { on: () => stdin, end: (input: string) => void (run.stdin = input) };
      const settled = Promise.resolve().then(() => {
        const said = answer(run);
        return { stdout: typeof said === "string" ? said : JSON.stringify(said), stderr: "" };
      });
      return Object.assign(settled, { child: { stdin } });
    },
  },
});
const { forgeFor } = await import("../../forge/forge.ts");

const HOST = "gitlab.example.com";
const REPO = repoSchema.parse(`gitlab:${HOST}/group/app`);
const gitlab = forgeFor(REPO);
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const START = "c".repeat(40);

const page = <T>(nodes: T[], next: string | null = null) => ({ pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes });

/** A detail answer, shaped as gitlab.com answered it for the sandbox's !3, with `fields` over it. */
function detail(fields: Record<string, unknown> = {}) {
  return {
    data: {
      project: {
        mergeRequest: {
          iid: "12",
          title: "Add count",
          description: "Counts items.",
          webUrl: `https://${HOST}/group/app/-/merge_requests/12`,
          createdAt: "2026-12-11T08:30:20Z",
          updatedAt: "2026-12-11T08:30:21Z",
          draft: false,
          state: "opened",
          diffHeadSha: HEAD,
          conflicts: false,
          sourceBranch: "feature-b",
          targetBranch: "feature-a",
          sourceProjectId: 1,
          targetProjectId: 1,
          sourceProject: { fullPath: "group/app" },
          author: { username: "kakbemomche" },
          diffStatsSummary: { additions: 2, deletions: 1 },
          headPipeline: null,
          labels: page([{ title: "backend", color: "#dc143c" }]),
          reviewers: page([]),
          approvedBy: page([]),
          commits: page([{ sha: HEAD }, { sha: "d".repeat(40) }]),
          ...fields,
        },
      },
    },
  };
}

const answerDetail = (json: unknown) => (answer = ({ args }) => (args.includes("graphql") ? json : assert.fail(`unexpected ${args.join(" ")}`)));

test("a merge request reads as the canonical PR: its words, branches, commits oldest first, labels, and no merge method", async () => {
  answerDetail(detail());
  const pr = await gitlab.viewPr(REPO, 12);
  assert.deepEqual(pr, {
    number: 12,
    title: "Add count",
    author: "kakbemomche",
    updatedAt: "2026-12-11T08:30:21Z",
    headSha: HEAD,
    createdAt: "2026-12-11T08:30:20Z",
    body: "Counts items.",
    url: `https://${HOST}/group/app/-/merge_requests/12`,
    headRefName: "feature-b",
    baseRefName: "feature-a",
    state: "OPEN",
    commits: ["d".repeat(40), HEAD],
    additions: 2,
    deletions: 1,
    checks: [],
    reviewers: [],
    labels: [{ name: "backend", color: "#dc143c" }],
    mergeMethods: [],
    conflicting: false,
  });
});

test("each reviewer's review state is their status, and an approver who isn't a reviewer is added as approved", async () => {
  const states = ["APPROVED", "REQUESTED_CHANGES", "REVIEWED", "UNREVIEWED", "REVIEW_STARTED", "UNAPPROVED", "A_STATE_GITLAB_ADDS_LATER"];
  const reviewers = [...states.map((reviewState) => ({ username: reviewState.toLowerCase(), mergeRequestInteraction: { reviewState } })), { username: "no-interaction", mergeRequestInteraction: null }];
  answerDetail(detail({ reviewers: page(reviewers), approvedBy: page([{ username: "approved" }, { username: "lead" }]) }));

  const { reviewers: read } = await gitlab.viewPr(REPO, 12);

  assert.deepEqual(
    read.map((reviewer) => (reviewer.kind === "user" ? [reviewer.login, reviewer.status] : assert.fail("GitLab has no team reviewers"))),
    [
      ["approved", "approved"],
      ["requested_changes", "changes-requested"],
      ["reviewed", "commented"],
      ["unreviewed", "awaiting"],
      ["review_started", "awaiting"],
      ["unapproved", "awaiting"],
      ["a_state_gitlab_adds_later", "awaiting"],
      ["no-interaction", "awaiting"],
      ["lead", "approved"],
    ],
  );
});

test("the head pipeline is the one check, linked on the host, its status folded as GitHub's checks fold", async () => {
  const outcomes = {
    SUCCESS: "passing",
    SKIPPED: "passing",
    FAILED: "failing",
    CANCELED: "failing",
    CREATED: "pending",
    WAITING_FOR_RESOURCE: "pending",
    PREPARING: "pending",
    WAITING_FOR_CALLBACK: "pending",
    PENDING: "pending",
    RUNNING: "pending",
    CANCELING: "pending",
    MANUAL: "pending",
    SCHEDULED: "pending",
    A_STATUS_GITLAB_ADDS_LATER: "pending",
  };
  for (const [status, outcome] of Object.entries(outcomes)) {
    answerDetail(detail({ headPipeline: { status, path: "/group/app/-/pipelines/77" } }));
    const { checks } = await gitlab.viewPr(REPO, 12);
    assert.deepEqual(checks, [{ name: "Pipeline", outcome, url: `https://${HOST}/group/app/-/pipelines/77` }], status);
  }
});

test("a pipeline path that would leave the host is unreadable, not a link", async () => {
  answerDetail(detail({ headPipeline: { status: "SUCCESS", path: "//elsewhere.example.net/x" } }));
  await assert.rejects(gitlab.viewPr(REPO, 12), (error) => error instanceof Refusal && /can't read/.test(error.message));
});

test("an open draft is DRAFT; a locked one is open; a closed draft is closed; a merged one merged", async () => {
  const cases = [
    [{ state: "opened", draft: true }, "DRAFT"],
    [{ state: "locked", draft: false }, "OPEN"],
    [{ state: "locked", draft: true }, "DRAFT"],
    [{ state: "closed", draft: true }, "CLOSED"],
    [{ state: "merged", draft: false }, "MERGED"],
  ] as const;
  for (const [fields, state] of cases) {
    answerDetail(detail(fields));
    assert.equal((await gitlab.viewPr(REPO, 12)).state, state, JSON.stringify(fields));
  }
});

test("conflicts block a merge as GitHub's do, and a fork's branch names its project", async () => {
  answerDetail(detail({ conflicts: true, sourceProjectId: 2, sourceProject: { fullPath: "someone/app" } }));
  const pr = await gitlab.viewPr(REPO, 12);
  assert.equal(pr.conflicting, true);
  assert.equal(pr.headRefName, "someone/app:feature-b");
});

test("a list past its first page is read from each cursor by its own constant document, with the merge request's variables", async () => {
  runs.length = 0;
  const later = Array.from({ length: 150 }, (_, index) => ({ sha: index.toString(16).padStart(40, "0") }));
  answer = ({ stdin }) => {
    const { query, variables } = JSON.parse(stdin ?? "{}");
    if (variables.after === undefined) return detail({ commits: page(later.slice(0, 100), "100") });
    assert.match(query, /page: commits\(first: 100, after: \$after\)/);
    return { data: { project: { mergeRequest: { page: page(later.slice(100)) } } } };
  };

  const { commits } = await gitlab.viewPr(REPO, 12);

  assert.equal(commits.length, 150);
  assert.equal(commits[0], later.at(-1)?.sha, "oldest first");
  assert.deepEqual(runs.map(({ stdin }) => JSON.parse(stdin ?? "{}").variables), [
    { projectPath: "group/app", iid: "12" },
    { projectPath: "group/app", iid: "12", after: "100" },
  ]);
  for (const { args } of runs) assert.deepEqual(args, ["api", "--hostname", HOST, "graphql", "--input", "-"]);
});

test("a merge request the reader can't see is not found; one whose diff GitLab is still working out is refused", async () => {
  answerDetail({ data: { project: { mergeRequest: null } } });
  await assert.rejects(gitlab.viewPr(REPO, 12), (error) => error instanceof Refusal && error.code === "not_found" && error.message === "GitLab has no merge request !12 in group/app that you can see.");
  answerDetail({ data: { project: null } });
  await assert.rejects(gitlab.viewPr(REPO, 12), (error) => error instanceof Refusal && error.code === "not_found");
  answerDetail(detail({ diffHeadSha: null }));
  await assert.rejects(gitlab.viewPr(REPO, 12), (error) => error instanceof Refusal && error.message === "GitLab is still preparing this diff. Try again in a moment.");
});

const MR_ENDPOINT = "projects/group%2Fapp/merge_requests/12";
const RAW_DIFF = "diff --git a/cart.js b/cart.js\n--- a/cart.js\n+++ b/cart.js\n@@ -1 +1 @@\n-a\n+b\n";
const refs = (head = HEAD, base = BASE, start = START) => ({ diff_refs: { base_sha: base, head_sha: head, start_sha: start } });

/** glab answering the merge request's refs, one answer per read in turn, and its raw diff. */
function snapshotGlab(refReads: unknown[]) {
  runs.length = 0;
  answer = ({ args }) => {
    if (args[3] === MR_ENDPOINT) return refReads.shift() ?? assert.fail("more ref reads than expected");
    if (args[3] === `${MR_ENDPOINT}/raw_diffs`) return RAW_DIFF;
    return assert.fail(`unexpected ${args.join(" ")}`);
  };
}

const endpoints = () => runs.map(({ args }) => args[3]);

test("the diff is accepted when the three refs agree before and after it, as head_sha and base_sha", async () => {
  snapshotGlab([refs(), refs()]);
  assert.deepEqual(await gitlab.snapshotPrDiff(REPO, 12), { headSha: HEAD, baseSha: BASE, diff: RAW_DIFF });
  assert.deepEqual(endpoints(), [MR_ENDPOINT, `${MR_ENDPOINT}/raw_diffs`, MR_ENDPOINT]);
});

test("a ref that moves during the first read is read again, and the second read is accepted", async () => {
  snapshotGlab([refs(), refs("e".repeat(40)), refs("e".repeat(40)), refs("e".repeat(40))]);
  assert.equal((await gitlab.snapshotPrDiff(REPO, 12)).headSha, "e".repeat(40));
  assert.equal(endpoints().length, 6);
});

test("the diff is refused when any one of the three refs differs before and after it, on both reads", async () => {
  const moved = "f".repeat(40);
  for (const [name, after] of [["head", refs(moved)], ["base", refs(HEAD, moved)], ["start", refs(HEAD, BASE, moved)]] as const) {
    snapshotGlab([refs(), after, refs(), after]);
    await assert.rejects(
      gitlab.snapshotPrDiff(REPO, 12),
      (error) => error instanceof Refusal && error.code === "conflict" && error.message === "The merge request is being pushed to right now. Try again in a moment.",
      name,
    );
    assert.equal(endpoints().length, 6, name);
  }
});

test("a merge request with no diff refs yet is refused before its diff is read", async () => {
  snapshotGlab([{ diff_refs: null }]);
  await assert.rejects(gitlab.snapshotPrDiff(REPO, 12), (error) => error instanceof Refusal && error.message === "GitLab is still preparing this diff. Try again in a moment.");
  assert.deepEqual(endpoints(), [MR_ENDPOINT]);
});

test("diff refs that aren't full commit shas are refused before the diff is read, so none becomes a refspec or a prompt's command", async () => {
  const malformed = ["main", "--upload-pack=touch /tmp/x", `${HEAD};rm -rf .`, HEAD.slice(0, 7), HEAD.toUpperCase()];
  for (const bad of malformed) {
    for (const refsWith of [refs(bad), refs(HEAD, bad), refs(HEAD, BASE, bad)]) {
      snapshotGlab([refsWith]);
      await assert.rejects(gitlab.snapshotPrDiff(REPO, 12), (error) => error instanceof Refusal && /can't read: diff_refs\.\w+_sha: not a full commit sha/.test(error.message), bad);
      assert.deepEqual(endpoints(), [MR_ENDPOINT], bad);
    }
  }
});

test("a merge request whose head or commits aren't full commit shas is unreadable", async () => {
  answerDetail(detail({ diffHeadSha: "main" }));
  await assert.rejects(gitlab.viewPr(REPO, 12), (error) => error instanceof Refusal && /can't read: .*diffHeadSha: not a full commit sha/.test(error.message));
  answerDetail(detail({ commits: page([{ sha: "--orphan" }]) }));
  await assert.rejects(gitlab.viewPr(REPO, 12), (error) => error instanceof Refusal && /can't read: .*commits\.nodes\.0\.sha: not a full commit sha/.test(error.message));
});

test("a file is read raw at its commit, its whole path one encoded segment", async () => {
  runs.length = 0;
  answer = () => "export const b = 1;\n";
  const content = await gitlab.readFileAt(REPO, HEAD, "dir/a b#c.ts");
  assert.equal(content, "export const b = 1;\n");
  assert.deepEqual(runs.map(({ args }) => args), [["api", "--hostname", HOST, `projects/group%2Fapp/repository/files/dir%2Fa%20b%23c.ts/raw?ref=${HEAD}`]]);
});

test("a sha that isn't a full commit sha is refused before glab runs", async () => {
  runs.length = 0;
  for (const sha of ["main", HEAD.slice(0, 7), `${HEAD}&lfs=true`, "g".repeat(40), `${HEAD}0`]) {
    await assert.rejects(gitlab.readFileAt(REPO, sha, "cart.js"), (error) => error instanceof Refusal && error.code === "invalid", sha);
  }
  assert.equal(runs.length, 0);
  answer = () => "";
  await gitlab.readFileAt(REPO, "0".repeat(64), "cart.js");
  assert.equal(runs.length, 1, "a SHA-256 commit reads");
});
