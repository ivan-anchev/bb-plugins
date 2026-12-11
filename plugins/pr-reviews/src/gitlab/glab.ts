// The only module that runs `glab`, and only as `glab api --hostname <host> …` on a host glab is
// signed in to (a GitLab repo key is minted only after sign-in.ts says so). An endpoint is built
// from typed parts; a body is JSON on stdin; a list is paged here, never by following a URL GitLab
// sent. It parses GitLab's JSON once into the canonical PR types, and maps every failure to a
// refusal the app can show.
import { z } from "zod";
import type { PrSummary } from "../contract.ts";
import { parseHostCommandFailure, runHostCommand } from "../forge/host-command.ts";
import type { ForgePr, FoundPr } from "../forge/pr.ts";
import { parseRepo, type Repo } from "../forge/repo.ts";
import { restEndpoint, type Segment } from "./endpoint.ts";
import { glabRefusalFor, graphqlRefusalOf } from "./glab-refusal.ts";
import { INBOX_QUERIES, inboxVariables, parseInboxSearch, parseStackContext, STACK_CONTEXT_QUERY } from "./inbox.ts";

// GitLab's largest page.
const PER_PAGE = 100;

const restMrSchema = z.object({
  iid: z.number(),
  title: z.string(),
  author: z.object({ username: z.string() }),
  updated_at: z.string(),
  sha: z.string(),
});

export async function listOpenPrs(repo: Repo): Promise<PrSummary[]> {
  const { host, path } = gitlabProject(repo);
  const mrs = z.array(restMrSchema).parse(await allPages(host, ["projects", path, "merge_requests"], { state: "opened" }));
  return mrs.map((mr) => ({ number: mr.iid, title: mr.title, author: mr.author.username, updatedAt: mr.updated_at, headSha: mr.sha }));
}

/**
 * The merge requests the sidebar's searches find in each of `repos` at `now` (epoch ms), and the open
 * and recently merged ones of the projects they are in, which hold their stack-mates.
 */
export async function readInbox(repos: Repo[], now: number): Promise<{ found: FoundPr[]; stackMates: ForgePr[] }> {
  const reads = await Promise.all(repos.map((repo) => readProjectInbox(repo, now)));
  return { found: reads.flatMap((read) => read.found), stackMates: reads.flatMap((read) => read.stackMates) };
}

async function readProjectInbox(repo: Repo, now: number): Promise<{ found: FoundPr[]; stackMates: ForgePr[] }> {
  const { host, path } = gitlabProject(repo);
  const answers = await Promise.all(INBOX_QUERIES.map((query) => graphql(host, query, inboxVariables(path, now))));
  const found = answers.flatMap((answer) => parseInboxSearch(answer, repo, now));
  if (found.length === 0) return { found, stackMates: [] };
  return { found, stackMates: parseStackContext(await graphql(host, STACK_CONTEXT_QUERY, { projectPath: path }), repo) };
}

/** A GitLab key's host and project path. Only forgeFor's GitLab adapter reads GitLab, so a GitHub key here is a bug. */
function gitlabProject(repo: Repo): { host: string; path: string } {
  const parts = parseRepo(repo);
  if (parts.forge !== "gitlab") throw new Error(`Not a GitLab project: ${repo}`);
  return { host: parts.host, path: parts.path };
}

/** Every item of a REST list, page by page, until a page holds fewer than PER_PAGE. */
async function allPages(host: string, segments: Segment[], query: Record<string, string>): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; ; page++) {
    const batch = z.array(z.unknown()).parse(await glabApi(host, [restEndpoint(segments, { ...query, per_page: PER_PAGE, page })]));
    items.push(...batch);
    if (batch.length < PER_PAGE) return items;
  }
}

/** A GraphQL read: the query, a module constant, and its variables go on stdin. An answer with `errors` is a refusal. */
async function graphql(host: string, query: string, variables: Record<string, string>): Promise<unknown> {
  const answer = await glabApi(host, ["graphql", "--input", "-"], JSON.stringify({ query, variables }));
  const refusal = graphqlRefusalOf(answer);
  if (refusal !== null) throw refusal;
  return answer;
}

async function glabApi(host: string, args: string[], input?: string): Promise<unknown> {
  let stdout: string;
  try {
    stdout = await runHostCommand("glab", ["api", "--hostname", host, ...args], input);
  } catch (error) {
    throw glabRefusalFor(parseHostCommandFailure(error));
  }
  return JSON.parse(stdout);
}
