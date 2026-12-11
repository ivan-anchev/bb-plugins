// The only module that runs `glab`, and only as `glab api --hostname <host> …` on a host glab is
// signed in to (a GitLab repo key is minted only after sign-in.ts says so). An endpoint is built
// from typed parts; a body is JSON on stdin; a list is paged here, never by following a URL GitLab
// sent. It parses GitLab's JSON once into the canonical PR types, and maps every failure to a
// refusal the app can show.
import { z } from "zod";
import type { PrSummary } from "../contract.ts";
import { parseHostCommandFailure, runGlab } from "../forge/host-command.ts";
import type { ForgePr, FoundPr } from "../forge/pr.ts";
import { parseRepo, type Repo } from "../forge/repo.ts";
import { restEndpoint, type Segment } from "./endpoint.ts";
import { glabRefusalFor, graphqlRefusalOf, unreadableAnswerRefusal } from "./glab-refusal.ts";
import {
  INBOX_QUERIES,
  inboxVariables,
  parseSearchAnswer,
  parseSearchPage,
  parseStackAnswer,
  parseStackPage,
  searchFinds,
  searchPageQuery,
  STACK_CONTEXT_QUERY,
  stackMatesOf,
  stackPageQuery,
  type GitLabMr,
  type Page,
} from "./inbox.ts";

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
  const mrs = await allPages(host, ["projects", path, "merge_requests"], { state: "opened" }, restMrSchema);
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
  const found = await searchProject(repo, now);
  if (found.length === 0) return { found, stackMates: [] };
  return { found, stackMates: await stackContextOf(repo) };
}

/** Every merge request each section search finds in `repo`'s project, every page of each. */
async function searchProject(repo: Repo, now: number): Promise<FoundPr[]> {
  const { host, path } = gitlabProject(repo);
  const variables = inboxVariables(path, now);
  const answers = await Promise.all(INBOX_QUERIES.map((query) => graphql(host, query, variables, parseSearchAnswer)));
  const searches = answers.flatMap(({ username, pages }) => pages.map(async ([name, first]) => {
    const mrs = await fromPage(first, (after) => graphql(host, searchPageQuery(name), { ...variables, after }, parseSearchPage));
    return searchFinds(name, mrs, username, repo, now);
  }));
  return (await Promise.all(searches)).flat();
}

/** The project's open and locked merge requests, every page, and its recently merged ones. */
async function stackContextOf(repo: Repo): Promise<ForgePr[]> {
  const { host, path } = gitlabProject(repo);
  const reads = await graphql(host, STACK_CONTEXT_QUERY, { projectPath: path }, parseStackAnswer);
  const mrs = await Promise.all(reads.map(([name, first]) => fromPage(first, (after) => graphql(host, stackPageQuery(name), { projectPath: path, after }, parseStackPage))));
  return stackMatesOf(mrs.flat(), repo);
}

/** The merge requests on `first` and every page after it, each read by `next` from the cursor GitLab gave. */
async function fromPage(first: Page, next: (after: string) => Promise<Page>): Promise<GitLabMr[]> {
  const mrs = [...first.mrs];
  for (let cursor = first.next; cursor !== null; ) {
    const page = await next(cursor);
    mrs.push(...page.mrs);
    cursor = page.next;
  }
  return mrs;
}

/** A GitLab key's host and project path. Only forgeFor's GitLab adapter reads GitLab, so a GitHub key here is a bug. */
function gitlabProject(repo: Repo): { host: string; path: string } {
  const parts = parseRepo(repo);
  if (parts.forge !== "gitlab") throw new Error(`Not a GitLab project: ${repo}`);
  return { host: parts.host, path: parts.path };
}

/** Every item of a REST list, page by page, until a page holds fewer than PER_PAGE. */
async function allPages<T>(host: string, segments: Segment[], query: Record<string, string>, item: z.ZodType<T>): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page++) {
    const batch = await glabApi(host, [restEndpoint(segments, { ...query, per_page: PER_PAGE, page })], z.array(item).parse);
    items.push(...batch);
    if (batch.length < PER_PAGE) return items;
  }
}

/**
 * A GraphQL read: the query, a module constant, and its variables go on stdin. An answer with
 * `errors` is a refusal; `decode` reads the rest.
 */
function graphql<T>(host: string, query: string, variables: Record<string, string>, decode: (json: unknown) => T): Promise<T> {
  return glabApi(host, ["graphql", "--input", "-"], (json) => {
    const refusal = graphqlRefusalOf(json);
    if (refusal !== null) throw refusal;
    return decode(json);
  }, JSON.stringify({ query, variables }));
}

/**
 * `glab api` on `host`, its answer read by `decode`. A failed run, and an answer that isn't the JSON
 * `decode` reads (a proxy's maintenance page, a schema GitLab changed), are refusals, so a host
 * that answers badly fails its own read and nothing else.
 */
async function glabApi<T>(host: string, args: string[], decode: (json: unknown) => T, input?: string): Promise<T> {
  let stdout: string;
  try {
    stdout = await runGlab(["api"], host, args, input);
  } catch (error) {
    throw glabRefusalFor(parseHostCommandFailure(error));
  }
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    throw unreadableAnswerRefusal(host, "it isn't JSON");
  }
  try {
    return decode(json);
  } catch (error) {
    if (error instanceof z.ZodError) throw unreadableAnswerRefusal(host, issuesOf(error));
    throw error;
  }
}

// "data.currentUser: Invalid input: expected object, received null", each of zod's issues.
const issuesOf = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
