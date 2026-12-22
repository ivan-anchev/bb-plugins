// Tests only: GitHub and GitLab as the PR watch and the handoff reach them, through gh and glab on
// the machine running bb, each as strict as the real CLI in what the plugin leans on.
import type { Cli } from "../watch/host-command.ts";

/**
 * A pull request as the fake GitHub holds it, in GitHub's words: its state, draft flag, review
 * decision, head commit, and its checks rolled up (null: none reported) with the names of the
 * failed ones.
 */
export type FakePr = {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  head: string;
  rollup: "SUCCESS" | "FAILURE" | "PENDING" | null;
  failed: string[];
};

/**
 * gh's answer to the watch's query, built as GitHub builds it: one aliased field per branch
 * variable, each with that branch's pull request, or none.
 */
function graphqlAnswer(args: string[], prs: ReadonlyMap<string, FakePr>): string {
  const branches = args.flatMap((arg) => {
    const match = /^(b\d+)=(.*)$/s.exec(arg);
    return match === null ? [] : [[match[1], match[2]] as const];
  });
  const field = (pr: FakePr | undefined) => ({
    nodes:
      pr === undefined
        ? []
        : [
            {
              number: pr.number,
              url: `https://github.com/acme/webhooks/pull/${pr.number}`,
              state: pr.state,
              isDraft: pr.isDraft,
              reviewDecision: pr.reviewDecision,
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: pr.head,
                      statusCheckRollup:
                        pr.rollup === null
                          ? null
                          : { state: pr.rollup, contexts: { nodes: [...pr.failed.map((name) => ({ __typename: "CheckRun", name, conclusion: "FAILURE" })), { __typename: "CheckRun", name: "lint", conclusion: "SUCCESS" }] } },
                    },
                  },
                ],
              },
            },
          ],
  });
  return JSON.stringify({ data: { repository: Object.fromEntries(branches.map(([alias, branch]) => [alias, field(prs.get(branch))])) } });
}

/**
 * gh's answer to the handoff's query for the branch a pull request is from, by its number. Like
 * gh, it fails for a number GitHub has no pull request under.
 */
function headAnswer(args: string[], prs: ReadonlyMap<string, FakePr>): string {
  const number = Number(args.find((arg) => arg.startsWith("number="))?.slice("number=".length));
  const branch = [...prs].find(([, pr]) => pr.number === number)?.[0];
  if (branch === undefined) throw Object.assign(new Error("Command failed: gh api graphql"), { code: 1, stderr: `GraphQL: Could not resolve to a PullRequest with the number of ${number}. (repository.pullRequest)\n` });
  return JSON.stringify({ data: { repository: { pullRequest: { headRefName: branch } } } });
}

/**
 * A merge request as the fake GitLab holds it, in GitLab's words: its iid, its state (lower case),
 * draft flag, whether it reads approved and how many approved it, its detailed merge status and
 * discussion counts, its head commit, and its head pipeline (null: none) with each failed or
 * canceled job.
 */
export type FakeMr = {
  iid: number;
  state: "opened" | "merged" | "closed" | "locked";
  draft: boolean;
  approved: boolean;
  approvers: number;
  detailedMergeStatus: string;
  resolvableDiscussionsCount: number;
  resolvedDiscussionsCount: number;
  head: string;
  pipeline: { status: string; jobs: { name: string; allowFailure: boolean }[] } | null;
};

/** How glab stands on a host: signed in, or its check failing with `error`. A host absent from the map is one glab doesn't know. */
type FakeSignIn = { state: "success" } | { state: "error"; error: string };

/** A glab run that exited 1, as Node's execFile rejects it. */
const glabExited = (args: readonly string[], stdout: string, stderr: string) => Object.assign(new Error(`Command failed: glab ${args.slice(0, 2).join(" ")}`), { code: 1, stdout, stderr });

/** The fields the watch's query must select for the fake GitLab to answer with them, as GitLab answers only what is asked. */
const MR_SELECTION = ["iid", "webUrl", "state", "draft", "approved", "approvedBy(first: 1) { nodes { id } }", "diffHeadSha", "headPipeline { status jobs(statuses: [FAILED, CANCELED], retried: false, first: 10) { nodes { name allowFailure } } }"];

/** The fields of a merge request the fake GitLab answers only when the query asks for them. */
const MR_FEEDBACK = ["detailedMergeStatus", "resolvableDiscussionsCount", "resolvedDiscussionsCount"] as const;

/**
 * The fake GitLab behind glab: glab's sign-in on each host, the one project path GitLab shows the
 * account, each branch's merge request, and the merge request fields its schema lacks, as an older
 * GitLab's does.
 */
type FakeGitLab = { hosts: ReadonlyMap<string, FakeSignIn>; project: string; mrs: ReadonlyMap<string, FakeMr>; lacks: ReadonlySet<string> };

/**
 * glab as strict as glab: `auth status --hostname H --output json` answers from the host's
 * sign-in, exiting 1 with no success entry for a host it doesn't know; `api graphql --hostname H`
 * answers its query. Any other arguments exit 1, as glab's own unknown-flag error does.
 */
function glabAnswer(args: readonly string[], gitlab: FakeGitLab): string {
  const [command, sub, hostFlag, host, ...rest] = args;
  if (hostFlag !== "--hostname" || host === undefined) throw glabExited(args, "", `Error: unknown flag or arguments: ${args.join(" ")}\n`);
  if (command === "auth" && sub === "status" && rest.join(" ") === "--output json") return authStatus(args, host, gitlab.hosts.get(host));
  if (command === "api" && sub === "graphql") return graphql(args, host, rest, gitlab);
  throw glabExited(args, "", `Error: unknown command "${args.join(" ")}" for "glab"\n`);
}

/** glab's `auth status --output json`: exit 0 with the host's success entry; exit 1 with its error entry on stdout; exit 1 with a message alone for a host glab doesn't know. */
function authStatus(args: readonly string[], host: string, signIn: FakeSignIn | undefined): string {
  if (signIn === undefined) throw glabExited(args, "", `x ${host} has not been authenticated with glab; run \`glab auth login --hostname ${host}\` to authenticate\n`);
  const entry = { host, state: signIn.state, user: "ivan", token_source: "keyring", api_endpoint: `https://${host}/api/v4/`, graphql_endpoint: `https://${host}/api/graphql/`, error: signIn.state === "error" ? signIn.error : "" };
  if (signIn.state === "error") throw glabExited(args, JSON.stringify({ hosts: [entry] }), "");
  return JSON.stringify({ hosts: [entry] });
}

/**
 * glab's `api graphql` against the fake GitLab: only `-f name=value` fields, the query among them;
 * each `b<i>` alias answered with that branch's merge request (iid a string, states lower case);
 * more than 5 branches refused, as GitLab's complexity limit refuses them; a project the account
 * can't see, or any project on a host glab isn't signed in to, answered `project: null`; a host
 * whose sign-in fails answered 401; a field the schema lacks refused as GitLab's GraphQL refuses it,
 * glab joining its errors one a line.
 */
function graphql(args: readonly string[], host: string, rest: readonly string[], gitlab: FakeGitLab): string {
  const fields = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const match = rest[i] === "-f" ? /^(\w+)=(.*)$/s.exec(rest[i + 1] ?? "") : null;
    if (match === null) throw glabExited(args, "", `Error: unknown flag or arguments: ${rest.slice(i).join(" ")}\n`);
    fields.set(match[1] ?? "", match[2] ?? "");
  }
  const query = fields.get("query") ?? "";
  const path = fields.get("path");
  const branches = [...fields].filter(([name]) => /^b\d+$/.test(name));
  if (branches.length > 5) throw glabExited(args, "", "glab: Query has complexity of 300, which exceeds max complexity of 250\n");
  if (path === undefined || !query.includes("project(fullPath: $path)")) throw glabExited(args, "", "glab: Variable $path of type ID! was provided invalid value\n");
  for (const [alias] of branches) if (!query.includes(`${alias}: mergeRequests(sourceBranches: [$${alias}], sort: CREATED_DESC, first: 1)`)) throw glabExited(args, "", `glab: Variable $${alias} is declared by anonymous query but not used\n`);
  for (const field of MR_SELECTION) if (!query.includes(field)) throw glabExited(args, "", `glab: the fake GitLab answers the fields the watch reads, and ${field} wasn't asked\n`);
  const lacking = [...gitlab.lacks].filter((field) => new RegExp(`\\b${field}\\b`).test(query));
  if (lacking.length > 0) throw glabExited(args, "", `glab: ${lacking.map((field) => `Field '${field}' doesn't exist on type 'MergeRequest'`).join("\n")}\n`);
  const signIn = gitlab.hosts.get(host);
  if (signIn?.state === "error") throw glabExited(args, '{"message":"401 Unauthorized"}', "glab: 401 Unauthorized (HTTP 401)\n");
  if (signIn === undefined || path.toLowerCase() !== gitlab.project.toLowerCase()) return JSON.stringify({ data: { project: null } });
  const node = (mr: FakeMr) => ({
    iid: String(mr.iid),
    webUrl: `https://${host}/${gitlab.project}/-/merge_requests/${mr.iid}`,
    state: mr.state,
    draft: mr.draft,
    approved: mr.approved,
    approvedBy: { nodes: mr.approvers > 0 ? [{ id: "gid://gitlab/User/1" }] : [] },
    ...Object.fromEntries(MR_FEEDBACK.filter((field) => query.includes(field)).map((field) => [field, mr[field]])),
    diffHeadSha: mr.head,
    headPipeline: mr.pipeline === null ? null : { status: mr.pipeline.status, jobs: { nodes: mr.pipeline.jobs.slice(0, 10) } },
  });
  const answered = branches.map(([alias, branch]) => {
    const mr = gitlab.mrs.get(branch);
    return [alias, { nodes: mr === undefined ? [] : [node(mr)] }] as const;
  });
  return JSON.stringify({ data: { project: Object.fromEntries(answered) } });
}

/** The fake forges: GitHub, GitLab, and gh and glab running against them. */
export function fakeForges() {
  /**
   * GitHub and gh as the PR watch reaches them: each branch's pull request, a failure every gh run
   * rejects with instead (null: none), and every run's arguments. A test sets them between ticks.
   * Set `pending` to hold every run's answer, GitHub's as the run began, until it settles, as a
   * slow network does.
   */
  const github: { prs: Map<string, FakePr>; failure: Error | null; pending: Promise<void> | null; runs: string[][] } = {
    prs: new Map(),
    failure: null,
    pending: null,
    runs: [],
  };
  /**
   * GitLab and glab as the PR watch reaches them (glabAnswer): glab's sign-in on each host, the one
   * project path GitLab shows the account, each branch's merge request, the merge request fields its
   * schema lacks, a failure every `api` run rejects with instead (null: none), and every run's
   * arguments. A test sets them between ticks.
   */
  const gitlab: { hosts: Map<string, FakeSignIn>; project: string; mrs: Map<string, FakeMr>; lacks: Set<string>; failure: Error | null; runs: string[][] } = {
    hosts: new Map(),
    project: "frontend/station-ws",
    mrs: new Map(),
    lacks: new Set(),
    failure: null,
    runs: [],
  };

  /** gh and glab on the machine running bb: gh answers as the fake GitHub, glab as the fake GitLab. */
  async function run(cli: Cli, args: string[]): Promise<string> {
    if (cli === "glab") {
      gitlab.runs.push(args);
      if (args[0] === "api" && gitlab.failure !== null) throw gitlab.failure;
      return glabAnswer(args, gitlab);
    }
    github.runs.push(args);
    if (github.failure !== null) throw github.failure;
    const answer = args.some((arg) => arg.startsWith("number=")) ? headAnswer(args, github.prs) : graphqlAnswer(args, github.prs);
    await github.pending;
    return answer;
  }

  return { github, gitlab, run };
}
