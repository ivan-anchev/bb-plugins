import { z } from "zod";
import { commitSchema } from "../../../model/agent/handoff.ts";
import { diffStatSchema } from "../../../model/changes/diff-stat.ts";
import type { BranchesRead, PrSnapshot, PrUnavailable } from "../../../model/verdict/pr.ts";
import { jsonOrNull, parseHostCommandFailure, type RunCli } from "../host-command.ts";
import type { ForgeRepo } from "../locate.ts";
import { glabFailure } from "./glab-failure.ts";

type GitLabRepo = Extract<ForgeRepo, { forge: "gitlab" }>;

const BRANCHES_PER_CALL = 5;

const MR_FIELDS = `iid webUrl state draft approved approvedBy(first: 1) { nodes { id } } diffHeadSha
  headPipeline { status jobs(statuses: [FAILED, CANCELED], retried: false, first: 10) { nodes { name allowFailure } } }`;

const NEWER_FIELDS = {
  detailedMergeStatus: "detailedMergeStatus",
  resolvableDiscussionsCount: "resolvableDiscussionsCount",
  resolvedDiscussionsCount: "resolvedDiscussionsCount",
  diffStatsSummary: "diffStatsSummary { additions deletions fileCount }",
} as const;
type NewerField = keyof typeof NEWER_FIELDS;

const FIELD_GAP = /Field '(\w+)' doesn't exist on type/g;

type ReadGitLab = (repo: GitLabRepo, branches: readonly string[]) => Promise<BranchesRead>;

export function createGitLabReader(run: RunCli): ReadGitLab {
  const lackingByHost = new Map<string, Set<NewerField>>();

  async function read(repo: GitLabRepo, branches: readonly string[]): Promise<BranchesRead> {
    const prs = new Map<string, PrSnapshot | null>();
    for (const chunk of chunksOf(branches, BRANCHES_PER_CALL)) {
      const chunkRead = await readChunk(repo, chunk);
      if (chunkRead.kind === "unavailable") return chunkRead;
      for (const [branch, pr] of chunkRead.prs) prs.set(branch, pr);
    }
    return { kind: "read", prs };
  }

  async function readChunk(repo: GitLabRepo, branches: readonly string[]): Promise<BranchesRead> {
    const lacking = lackingByHost.get(repo.host) ?? new Set<NewerField>();
    lackingByHost.set(repo.host, lacking);
    let stdout: string;
    try {
      stdout = await run("glab", queryArgs(repo, branches, lacking));
    } catch (error) {
      const failure = parseHostCommandFailure(error);
      const gaps = newerFieldsNamed(failure.stderr).filter((field) => !lacking.has(field));
      if (gaps.length === 0) return unavailable(glabFailure(repo.host, failure));
      for (const field of gaps) lacking.add(field);
      return readChunk(repo, branches);
    }
    return answerRead(repo, parseAnswer(stdout, branches));
  }

  return read;
}

function answerRead(repo: GitLabRepo, answer: Answer): BranchesRead {
  switch (answer.kind) {
    case "read":
      return answer;
    case "no-project":
      return unavailable({ kind: "persistent", forge: "gitlab", reason: `glab is signed in to ${repo.host} but can't see \`${repo.path}\`: check the project's git remote, and that the account glab is signed in as can read it` });
    case "unreadable":
      return unavailable({ kind: "transient", forge: "gitlab", reason: `GitLab at ${repo.host} answered with something other than the merge requests the plugin asked for` });
    default:
      return answer satisfies never;
  }
}

const isNewerField = (name: string): name is NewerField => Object.hasOwn(NEWER_FIELDS, name);

const newerFieldsNamed = (stderr: string): NewerField[] => [...stderr.matchAll(FIELD_GAP)].map((match) => match[1] ?? "").filter(isNewerField);

function queryArgs({ host, path }: GitLabRepo, branches: readonly string[], lacking: ReadonlySet<NewerField>): string[] {
  const variables = branches.map((_, i) => `$b${i}: String!`).join(", ");
  const newer = Object.keys(NEWER_FIELDS).filter(isNewerField).filter((field) => !lacking.has(field)).map((field) => NEWER_FIELDS[field]);
  const selection = [MR_FIELDS, ...newer].join("\n  ");
  const fields = branches.map((_, i) => `b${i}: mergeRequests(sourceBranches: [$b${i}], sort: CREATED_DESC, first: 1) { nodes { ${selection} } }`).join("\n");
  const query = `query($path: ID!, ${variables}) { project(fullPath: $path) {\n${fields}\n} }`;
  return ["api", "graphql", "--hostname", host, "-f", `query=${query}`, "-f", `path=${path}`, ...branches.flatMap((branch, i) => ["-f", `b${i}=${branch}`])];
}

const PIPELINE_CI: Partial<Record<string, PrSnapshot["ci"]>> = { SUCCESS: "pass", FAILED: "fail", CANCELED: "fail", MANUAL: "blocked", SKIPPED: "none" };
const STATE = { opened: "open", locked: "open", merged: "merged", closed: "closed" } as const;

const mrFieldsSchema = z.object({
  iid: z.string().regex(/^\d+$/),
  webUrl: z.url(),
  state: z.enum(["opened", "locked", "merged", "closed"]),
  draft: z.boolean(),
  approved: z.boolean(),
  approvedBy: z.object({ nodes: z.array(z.unknown()) }),
  diffHeadSha: commitSchema,
  detailedMergeStatus: z.string().nullable().default(null),
  resolvableDiscussionsCount: z.number().int().nullable().default(null),
  resolvedDiscussionsCount: z.number().int().nullable().default(null),
  diffStatsSummary: diffStatSchema.nullable().default(null),
  headPipeline: z.object({ status: z.string(), jobs: z.object({ nodes: z.array(z.object({ name: z.string(), allowFailure: z.boolean() })) }) }).nullable(),
});
type MrNode = z.output<typeof mrFieldsSchema>;

const mrNodeSchema = mrFieldsSchema.transform((mr): PrSnapshot => {
  const ci = mr.headPipeline === null ? "none" : (PIPELINE_CI[mr.headPipeline.status] ?? "pending");
  return {
    forge: "gitlab",
    number: Number(mr.iid),
    url: mr.webUrl,
    state: STATE[mr.state],
    draft: mr.draft,
    review: reviewOf(mr),
    unresolvedDiscussions: unresolvedOf(mr),
    ci,
    headSha: mr.diffHeadSha,
    failedChecks: ci === "fail" && mr.headPipeline !== null ? mr.headPipeline.jobs.nodes.filter((job) => !job.allowFailure).map((job) => job.name) : [],
    diff: mr.diffStatsSummary,
  };
});

function reviewOf(mr: MrNode): PrSnapshot["review"] {
  if (mr.detailedMergeStatus === "REQUESTED_CHANGES") return "changes-requested";
  if ((unresolvedOf(mr) ?? 0) > 0) return "unresolved-discussions";
  return mr.approved && mr.approvedBy.nodes.length > 0 ? "approved" : "none";
}

const unresolvedOf = ({ resolvableDiscussionsCount: resolvable, resolvedDiscussionsCount: resolved }: MrNode): number | null =>
  resolvable === null ? null : Math.max(resolvable - (resolved ?? 0), 0);

const responseSchema = z.object({ data: z.object({ project: z.record(z.string(), z.object({ nodes: z.array(mrNodeSchema).max(1) })).nullable() }) });

type Answer = { kind: "read"; prs: Map<string, PrSnapshot | null> } | { kind: "no-project" } | { kind: "unreadable" };

function parseAnswer(stdout: string, branches: readonly string[]): Answer {
  const parsed = responseSchema.safeParse(jsonOrNull(stdout));
  if (!parsed.success) return { kind: "unreadable" };
  const { project } = parsed.data.data;
  if (project === null) return { kind: "no-project" };
  const prs = new Map<string, PrSnapshot | null>();
  for (const [i, branch] of branches.entries()) {
    const field = project[`b${i}`];
    if (field === undefined) return { kind: "unreadable" };
    prs.set(branch, field.nodes[0] ?? null);
  }
  return { kind: "read", prs };
}

const unavailable = (why: PrUnavailable): BranchesRead => ({ kind: "unavailable", unavailable: why });

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));
}
