import type { Cli } from "../watch/host-command.ts";

export type FakePr = {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  head: string;
  rollup: "SUCCESS" | "FAILURE" | "PENDING" | null;
  failed: string[];
  diff?: { additions: number; deletions: number; changedFiles: number };
};

const NO_DIFF = { additions: 0, deletions: 0, changedFiles: 0 };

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
              ...(pr.diff ?? NO_DIFF),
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

function headAnswer(args: string[], prs: ReadonlyMap<string, FakePr>): string {
  const number = Number(args.find((arg) => arg.startsWith("number="))?.slice("number=".length));
  const branch = [...prs].find(([, pr]) => pr.number === number)?.[0];
  if (branch === undefined) throw Object.assign(new Error("Command failed: gh api graphql"), { code: 1, stderr: `GraphQL: Could not resolve to a PullRequest with the number of ${number}. (repository.pullRequest)\n` });
  return JSON.stringify({ data: { repository: { pullRequest: { headRefName: branch } } } });
}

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
  diffStatsSummary?: { additions: number; changes: number; deletions: number; fileCount: number } | null;
};

type FakeSignIn = { state: "success" } | { state: "error"; error: string };

const glabExited = (args: readonly string[], stdout: string, stderr: string) => Object.assign(new Error(`Command failed: glab ${args.slice(0, 2).join(" ")}`), { code: 1, stdout, stderr });

const MR_SELECTION = ["iid", "webUrl", "state", "draft", "approved", "approvedBy(first: 1) { nodes { id } }", "diffHeadSha", "headPipeline { status jobs(statuses: [FAILED, CANCELED], retried: false, first: 10) { nodes { name allowFailure } } }"];

const MR_FEEDBACK = ["detailedMergeStatus", "resolvableDiscussionsCount", "resolvedDiscussionsCount"] as const;

type FakeGitLab = { hosts: ReadonlyMap<string, FakeSignIn>; project: string; mrs: ReadonlyMap<string, FakeMr>; lacks: ReadonlySet<string> };

function glabAnswer(args: readonly string[], gitlab: FakeGitLab): string {
  const [command, sub, hostFlag, host, ...rest] = args;
  if (hostFlag !== "--hostname" || host === undefined) throw glabExited(args, "", `Error: unknown flag or arguments: ${args.join(" ")}\n`);
  if (command === "auth" && sub === "status" && rest.join(" ") === "--output json") return authStatus(args, host, gitlab.hosts.get(host));
  if (command === "api" && sub === "graphql") return graphql(args, host, rest, gitlab);
  throw glabExited(args, "", `Error: unknown command "${args.join(" ")}" for "glab"\n`);
}

function authStatus(args: readonly string[], host: string, signIn: FakeSignIn | undefined): string {
  if (signIn === undefined) throw glabExited(args, "", `x ${host} has not been authenticated with glab; run \`glab auth login --hostname ${host}\` to authenticate\n`);
  const entry = { host, state: signIn.state, user: "ivan", token_source: "keyring", api_endpoint: `https://${host}/api/v4/`, graphql_endpoint: `https://${host}/api/graphql/`, error: signIn.state === "error" ? signIn.error : "" };
  if (signIn.state === "error") throw glabExited(args, JSON.stringify({ hosts: [entry] }), "");
  return JSON.stringify({ hosts: [entry] });
}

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
    ...(query.includes("diffStatsSummary { additions deletions fileCount }") ? { diffStatsSummary: mr.diffStatsSummary ?? null } : {}),
    diffHeadSha: mr.head,
    headPipeline: mr.pipeline === null ? null : { status: mr.pipeline.status, jobs: { nodes: mr.pipeline.jobs.slice(0, 10) } },
  });
  const answered = branches.map(([alias, branch]) => {
    const mr = gitlab.mrs.get(branch);
    return [alias, { nodes: mr === undefined ? [] : [node(mr)] }] as const;
  });
  return JSON.stringify({ data: { project: Object.fromEntries(answered) } });
}

export function fakeForges() {
  const github: { prs: Map<string, FakePr>; failure: Error | null; pending: Promise<void> | null; runs: string[][] } = {
    prs: new Map(),
    failure: null,
    pending: null,
    runs: [],
  };
  const gitlab: { hosts: Map<string, FakeSignIn>; project: string; mrs: Map<string, FakeMr>; lacks: Set<string>; failure: Error | null; runs: string[][] } = {
    hosts: new Map(),
    project: "frontend/station-ws",
    mrs: new Map(),
    lacks: new Set(),
    failure: null,
    runs: [],
  };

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
