import { z } from "zod";
import { commitSchema } from "../../../model/agent/handoff.ts";
import type { BranchesRead, PrSnapshot } from "../../../model/verdict/pr.ts";
import { jsonOrNull, parseHostCommandFailure, type RunCli } from "../host-command.ts";
import { ghFailure, UNREADABLE_ANSWER } from "./gh-failure.ts";

export async function readGitHub(run: RunCli, repo: string, branches: readonly string[]): Promise<BranchesRead> {
  let stdout: string;
  try {
    stdout = await run("gh", prQueryArgs(repo, branches));
  } catch (error) {
    return { kind: "unavailable", unavailable: ghFailure(parseHostCommandFailure(error)) };
  }
  const prs = parsePrs(stdout, branches);
  return prs === null ? { kind: "unavailable", unavailable: UNREADABLE_ANSWER } : { kind: "read", prs };
}

const PR_FIELDS = `number url state isDraft reviewDecision additions deletions changedFiles
  commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 100) { nodes {
    __typename ... on CheckRun { name conclusion } ... on StatusContext { context state } } } } } } }`;

function prQueryArgs(repo: string, branches: readonly string[]): string[] {
  const [owner, name] = repo.split("/");
  const variables = branches.map((_, i) => `$b${i}: String!`).join(", ");
  const fields = branches.map((_, i) => `b${i}: pullRequests(headRefName: $b${i}, first: 1, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { ${PR_FIELDS} } }`).join("\n");
  const query = `query($owner: String!, $name: String!, ${variables}) { repository(owner: $owner, name: $name) {\n${fields}\n} }`;
  return ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`, ...branches.flatMap((branch, i) => ["-f", `b${i}=${branch}`])];
}

const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;

export function parsePrUrl(url: string): { repo: string; number: number } | null {
  const match = PR_URL.exec(url.trim());
  return match === null ? null : { repo: `${match[1]}/${match[2]}`, number: Number(match[3]) };
}

export function prHeadQueryArgs(repo: string, number: number): string[] {
  const [owner, name] = repo.split("/");
  const query = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefName } } }";
  return ["api", "graphql", "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`];
}

const headResponseSchema = z.object({ data: z.object({ repository: z.object({ pullRequest: z.object({ headRefName: z.string().min(1) }).nullable() }) }) });

export function parsePrHead(stdout: string): string | null {
  const parsed = headResponseSchema.safeParse(jsonOrNull(stdout));
  return parsed.success ? (parsed.data.data.repository.pullRequest?.headRefName ?? null) : null;
}

const rollupStateSchema = z.enum(["SUCCESS", "FAILURE", "ERROR", "PENDING", "EXPECTED"]).catch("PENDING");
const FAILED_CONCLUSIONS = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]);
const FAILED_STATES = new Set(["FAILURE", "ERROR"]);

const contextSchema = z.union([
  z.object({ __typename: z.literal("CheckRun"), name: z.string(), conclusion: z.string().nullable() }).transform(({ name, conclusion }) => ({ name, failed: conclusion !== null && FAILED_CONCLUSIONS.has(conclusion) })),
  z.object({ __typename: z.literal("StatusContext"), context: z.string(), state: z.string() }).transform(({ context, state }) => ({ name: context, failed: FAILED_STATES.has(state) })),
  z.object({ __typename: z.string() }).transform(() => null),
]);

const CI: Record<z.infer<typeof rollupStateSchema>, PrSnapshot["ci"]> = { SUCCESS: "pass", FAILURE: "fail", ERROR: "fail", PENDING: "pending", EXPECTED: "pending" };
const STATE = { OPEN: "open", MERGED: "merged", CLOSED: "closed" } as const;
const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "changes-requested" } as const;

const prNodeSchema = z
  .object({
    number: z.number().int().positive(),
    url: z.url(),
    state: z.enum(["OPEN", "MERGED", "CLOSED"]),
    isDraft: z.boolean(),
    reviewDecision: z.enum(["APPROVED", "CHANGES_REQUESTED"]).nullable().catch(null),
    additions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    changedFiles: z.number().int().nonnegative(),
    commits: z.object({
      nodes: z.tuple([z.object({ commit: z.object({ oid: commitSchema, statusCheckRollup: z.object({ state: rollupStateSchema, contexts: z.object({ nodes: z.array(contextSchema) }) }).nullable() }) })]),
    }),
  })
  .transform((pr): PrSnapshot => {
    const [{ commit }] = pr.commits.nodes;
    const rollup = commit.statusCheckRollup;
    const ci = rollup === null ? "none" : CI[rollup.state];
    return {
      forge: "github",
      number: pr.number,
      url: pr.url,
      state: STATE[pr.state],
      draft: pr.isDraft,
      review: pr.reviewDecision === null ? "none" : REVIEW[pr.reviewDecision],
      ci,
      headSha: commit.oid,
      failedChecks: ci === "fail" && rollup !== null ? rollup.contexts.nodes.flatMap((check) => (check?.failed ? [check.name] : [])) : [],
      diff: { additions: pr.additions, deletions: pr.deletions, fileCount: pr.changedFiles },
    };
  });

const responseSchema = z.object({ data: z.object({ repository: z.record(z.string(), z.object({ nodes: z.array(prNodeSchema).max(1) })) }) });

function parsePrs(stdout: string, branches: readonly string[]): Map<string, PrSnapshot | null> | null {
  const parsed = responseSchema.safeParse(jsonOrNull(stdout));
  if (!parsed.success) return null;
  const { repository } = parsed.data.data;
  const prs = new Map<string, PrSnapshot | null>();
  for (const [i, branch] of branches.entries()) {
    const field = repository[`b${i}`];
    if (field === undefined) return null;
    prs.set(branch, field.nodes[0] ?? null);
  }
  return prs;
}
