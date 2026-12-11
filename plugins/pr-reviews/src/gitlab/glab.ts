// The only module that runs `glab`, and only as `glab api --hostname <host> …` on a host glab is
// signed in to (a GitLab repo key is minted only after sign-in.ts says so). An endpoint is built
// from typed parts; a body is JSON on stdin; a list is paged here, never by following a URL GitLab
// sent. It parses GitLab's JSON once into the canonical PR types, and maps every failure to a
// refusal the app can show.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { PrDetail, PrSummary } from "../contract.ts";
import { parseHostCommandFailure, runGlab } from "../forge/host-command.ts";
import type { ForgePr, FoundPr, PrDiffSnapshot } from "../forge/pr.ts";
import { parseRepo, type Repo } from "../forge/repo.ts";
import { restEndpoint, type Segment } from "./endpoint.ts";
import { glabRefusalFor, graphqlRefusalOf, unreadableAnswerRefusal } from "./glab-refusal.ts";
import type { Paged } from "./graphql-page.ts";
import { INBOX_QUERIES, inboxVariables, parseSearchAnswer, parseStackAnswer, searchFinds, STACK_CONTEXT_QUERY, stackMatesOf } from "./inbox.ts";
import { MR_DETAIL_QUERY, parseMrDetailAnswer, toPrDetail } from "./mr-detail.ts";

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
  const finds = answers.flatMap(({ username, searches }) => searches.map(async (search) => searchFinds(search.name, await allNodes(host, variables, search), username, repo, now)));
  return (await Promise.all(finds)).flat();
}

/** The project's open and locked merge requests, every page, and its recently merged ones. */
async function stackContextOf(repo: Repo): Promise<ForgePr[]> {
  const { host, path } = gitlabProject(repo);
  const variables = { projectPath: path };
  const { merged, paged } = await graphql(host, STACK_CONTEXT_QUERY, variables, parseStackAnswer);
  const open = await Promise.all(paged.map((read) => allNodes(host, variables, read)));
  return stackMatesOf([...merged, ...open.flat()], repo);
}

export async function viewPr(repo: Repo, number: number): Promise<PrDetail> {
  const { host, path } = gitlabProject(repo);
  const variables = { projectPath: path, iid: String(number) };
  const read = await graphql(host, MR_DETAIL_QUERY, variables, parseMrDetailAnswer);
  if (read === null) throw new Refusal({ code: "not_found", message: `GitLab has no merge request !${number} in ${path} that you can see.` });
  const { mr, lists } = read;
  if (mr.diffHeadSha === null || mr.diffStatsSummary === null) throw stillPreparing();
  const [labels, reviewers, approvedBy, commits] = await Promise.all([
    allNodes(host, variables, lists.labels),
    allNodes(host, variables, lists.reviewers),
    allNodes(host, variables, lists.approvedBy),
    allNodes(host, variables, lists.commits),
  ]);
  return toPrDetail(host, mr, { labels, reviewers, approvedBy, commits }, mr.diffHeadSha, mr.diffStatsSummary);
}

const stillPreparing = () => new Refusal({ code: "conflict", message: "GitLab is still preparing this diff. Try again in a moment." });

// The three commits GitLab diffs a merge request by: the base it diffs from, the head, and the
// target branch's commit when the diff was made.
const diffRefsSchema = z.object({ base_sha: z.string(), head_sha: z.string(), start_sha: z.string() });
type DiffRefs = z.infer<typeof diffRefsSchema>;
const mrRefsSchema = z.object({ diff_refs: diffRefsSchema.nullable() });

/**
 * `raw_diffs` serves the merge request's diff as git prints it, by the refs GitLab holds at that
 * moment, and takes no commit. So read the refs before and after the diff and accept only a diff
 * they agree on: a push in between changed it. The base is the commit GitLab diffs from, an
 * ancestor of the head, so `git diff base...head` gives the same hunks.
 */
export async function snapshotPrDiff(repo: Repo, number: number): Promise<PrDiffSnapshot> {
  const { host, path } = gitlabProject(repo);
  const mr: Segment[] = ["projects", path, "merge_requests", number];
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await diffRefsOf(host, mr);
    const diff = await glabRead(host, [restEndpoint([...mr, "raw_diffs"])]);
    const after = await diffRefsOf(host, mr);
    if (sameRefs(before, after)) return { headSha: before.head_sha, baseSha: before.base_sha, diff };
  }
  throw new Refusal({ code: "conflict", message: "The merge request is being pushed to right now. Try again in a moment." });
}

async function diffRefsOf(host: string, mr: Segment[]): Promise<DiffRefs> {
  const { diff_refs } = await glabApi(host, [restEndpoint(mr)], mrRefsSchema.parse);
  if (diff_refs === null) throw stillPreparing();
  return diff_refs;
}

const sameRefs = (one: DiffRefs, other: DiffRefs) => one.base_sha === other.base_sha && one.head_sha === other.head_sha && one.start_sha === other.start_sha;

// A commit is named by its full sha only: SHA-1's 40 hex digits, or SHA-256's 64.
const COMMIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The text of the file at `path` in commit `sha`. The path is one segment, every `/` in it encoded. */
export async function readFileAt(repo: Repo, sha: string, path: string): Promise<string> {
  if (!COMMIT_SHA.test(sha)) throw new Refusal({ code: "invalid", message: "That isn't a commit's full sha." });
  const { host, path: project } = gitlabProject(repo);
  return glabRead(host, [restEndpoint(["projects", project, "repository", "files", path, "raw"], { ref: sha })]);
}

/** The nodes on a read's first page and every page after it, each read from the cursor GitLab gave, with the read's own `variables`. */
async function allNodes<T>(host: string, variables: Record<string, string>, { first, later }: Paged<T>): Promise<T[]> {
  const nodes = [...first.nodes];
  for (let cursor = first.next; cursor !== null; ) {
    const page = await graphql(host, later.query, { ...variables, after: cursor }, later.parse);
    nodes.push(...page.nodes);
    cursor = page.next;
  }
  return nodes;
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

/** `glab api` on `host`: what GitLab answered, as it sent it. A failed run is a refusal. */
async function glabRead(host: string, args: string[], input?: string): Promise<string> {
  try {
    return await runGlab(["api"], host, args, input);
  } catch (error) {
    throw glabRefusalFor(parseHostCommandFailure(error));
  }
}

/**
 * `glab api` on `host`, its answer read by `decode`. A failed run, and an answer that isn't the JSON
 * `decode` reads (a proxy's maintenance page, a schema GitLab changed), are refusals, so a host
 * that answers badly fails its own read and nothing else.
 */
async function glabApi<T>(host: string, args: string[], decode: (json: unknown) => T, input?: string): Promise<T> {
  const stdout = await glabRead(host, args, input);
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
