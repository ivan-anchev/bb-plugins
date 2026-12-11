// The sidebar's merge requests as GitLab's GraphQL API serves them, one project at a time: the
// reader's authored and review-requested merge requests, each search scoped to the project by
// `projectPath`, and the project's open and recently merged ones, which hold the found ones'
// stack-mates. glab.ts runs the queries and follows each search's cursor to its last page. Pure.
//
// GitLab lists a merge request that is being merged as `locked`, apart from `opened`, so each open
// search has a locked twin; both are open. The first pages are split over documents that each score
// under GitLab's limit of 250 for an authenticated query, and a later page is one search's alone.
// Measured on gitlab.com with `queryComplexity { score limit }`: the searches' first pages 207, 207
// and 83, the stack-mates' 174, and any later page 83 at most.
import { z } from "zod";
import type { SectionKey } from "../../contract.ts";
import { endedRecently, windowOpensAt, type ForgePr, type FoundPr } from "../../forge/pr.ts";
import type { Repo } from "../../forge/repo.ts";
import { pageFields, pageSchema, type Page, type Paged } from "../graphql-page.ts";
import { headRefOf, mrStateSchema, prStateOf } from "../merge-request.ts";

// GitLab's largest page. A merge request is locked only while it merges, so its pages are small.
const PAGE = 100;
const LOCKED_PAGE = 20;
// How many of a project's merged merge requests to read for stack-mates, as GitHub's stack context.
const RECENTLY_MERGED = 20;

const MR_FIELDS = `fragment InboxMr on MergeRequest {
  iid title draft state updatedAt mergedAt closedAt sourceBranch targetBranch sourceProjectId targetProjectId
  sourceProject { fullPath } author { username } headPipeline { status }
  reviewers { nodes { mergeRequestInteraction { reviewState } } } }`;

/** A list of merge requests in a document: the field that reads it, its filter and order, and its page size. */
type Read = { field: string; filter: string; first: number };

const searchNameSchema = z.enum(["authoredOpen", "authoredLocked", "authoredClosed", "authoredMerged", "review", "reviewLocked", "reviewMerged"]);
type SearchName = z.infer<typeof searchNameSchema>;

type Search = Read & {
  section: SectionKey;
  /** A closed or merged search's end, which must be in the sidebar's window. */
  endedAt?: "closedAt" | "mergedAt";
  /** Needs my review: not a draft, and not the reader's own. */
  awaitsReader?: true;
};

const authored = (filter: string, first = PAGE): Read => ({ field: "authoredMergeRequests", filter: `${filter}, sort: UPDATED_DESC`, first });
const reviewRequested = (filter: string, first = PAGE): Read => ({ field: "reviewRequestedMergeRequests", filter: `${filter}, sort: UPDATED_DESC`, first });

/**
 * Each search, the section it fills and its filter. Closing a merge request updates it, so the closed
 * search asks for those updated in the window, and searchFinds cuts them to the ones closed in it.
 */
const SEARCHES: Record<SearchName, Search> = {
  authoredOpen: { ...authored("state: opened"), section: "authored" },
  authoredLocked: { ...authored("state: locked", LOCKED_PAGE), section: "authored" },
  authoredClosed: { ...authored("state: closed, updatedAfter: $since"), section: "authored", endedAt: "closedAt" },
  authoredMerged: { ...authored("state: merged, mergedAfter: $since"), section: "merged", endedAt: "mergedAt" },
  review: { ...reviewRequested("state: opened"), section: "review", awaitsReader: true },
  reviewLocked: { ...reviewRequested("state: locked", LOCKED_PAGE), section: "review", awaitsReader: true },
  reviewMerged: { ...reviewRequested("state: merged, mergedAfter: $since"), section: "merged", endedAt: "mergedAt" },
};

const PAGE_FIELDS = pageFields("...InboxMr");

const readField = (alias: string, { field, filter, first }: Read, scope: string, after: boolean) =>
  `${alias}: ${field}(${scope}${filter}, first: ${first}${after ? ", after: $after" : ""}) ${PAGE_FIELDS}`;

/** A document's variable declarations: `$projectPath` always, `$since` and `$after` where its reads use them. */
function declarations(projectPath: string, reads: string[], after: boolean): string {
  const since = reads.some((read) => read.includes("$since"));
  return [`$projectPath: ${projectPath}`, ...(since ? ["$since: Time!"] : []), ...(after ? ["$after: String!"] : [])].join(", ");
}

/** The searches `names` in one document; `after`: one search's later page, from `$after`, answered as `page`. */
function searchDocument(names: SearchName[], after: boolean): string {
  const reads = names.map((name) => readField(after ? "page" : name, SEARCHES[name], "projectPath: $projectPath, ", after));
  return `${MR_FIELDS}\nquery(${declarations("String!", reads, after)}) {\n  currentUser {\n    username\n    ${reads.join("\n    ")}\n  }\n}`;
}

/** The searches' first pages, each document under GitLab's complexity limit. */
export const INBOX_QUERIES = [
  searchDocument(["authoredOpen", "authoredLocked", "authoredClosed"], false),
  searchDocument(["authoredMerged", "review", "reviewLocked"], false),
  searchDocument(["reviewMerged"], false),
];

// Each search's later pages, one document per search, keyed by the name it was built from.
const SEARCH_PAGE_QUERIES = z
  .record(searchNameSchema, z.string())
  .parse(Object.fromEntries(searchNameSchema.options.map((name) => [name, searchDocument([name], true)])));

/** The variables of every search document for the project at `path`, at `now` (epoch ms); a later page adds `after`. */
export const inboxVariables = (path: string, now: number) => ({ projectPath: path, since: new Date(windowOpensAt(now)).toISOString() });

const stackNameSchema = z.enum(["open", "locked", "merged"]);
type StackName = z.infer<typeof stackNameSchema>;
const pagedStackNameSchema = stackNameSchema.exclude(["merged"]);
type PagedStackName = z.infer<typeof pagedStackNameSchema>;

// The project's open and locked merge requests, every page of them, and its RECENTLY_MERGED most
// recently merged ones, which are all the stack context reads of those.
const STACK_READS: Record<StackName, Read> = {
  open: { field: "mergeRequests", filter: "state: opened, sort: UPDATED_DESC", first: PAGE },
  locked: { field: "mergeRequests", filter: "state: locked, sort: UPDATED_DESC", first: LOCKED_PAGE },
  merged: { field: "mergeRequests", filter: "state: merged, sort: MERGED_AT_DESC", first: RECENTLY_MERGED },
};

/** The project's reads `names` in one document; `after`: one read's later page, from `$after`, answered as `page`. */
function stackDocument(names: StackName[], after: boolean): string {
  const reads = names.map((name) => readField(after ? "page" : name, STACK_READS[name], "", after));
  return `${MR_FIELDS}\nquery(${declarations("ID!", reads, after)}) {\n  project(fullPath: $projectPath) {\n    ${reads.join("\n    ")}\n  }\n}`;
}

/** A project's open, locked and recently merged merge requests: their first pages. Its variable is `projectPath`. */
export const STACK_CONTEXT_QUERY = stackDocument(stackNameSchema.options, false);

// The later pages of the project's open and locked merge requests, one document per read, keyed by the name it was built from.
const STACK_PAGE_QUERIES = z
  .record(pagedStackNameSchema, z.string())
  .parse(Object.fromEntries(pagedStackNameSchema.options.map((name) => [name, stackDocument([name], true)])));

// GitLab adds pipeline statuses and review states over time, so both stay strings; only the ones the
// sidebar flags are compared against.
const mrSchema = z.object({
  iid: z.string().regex(/^\d+$/).transform(Number),
  title: z.string(),
  draft: z.boolean(),
  state: mrStateSchema,
  updatedAt: z.string(),
  mergedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  sourceProjectId: z.number().nullable(),
  targetProjectId: z.number(),
  // A fork the reader can't see, or one that was deleted, reads as null.
  sourceProject: z.object({ fullPath: z.string() }).nullable(),
  // A deleted account's merge request has no author.
  author: z.object({ username: z.string() }).nullable(),
  headPipeline: z.object({ status: z.string() }).nullable(),
  reviewers: z.object({ nodes: z.array(z.object({ mergeRequestInteraction: z.object({ reviewState: z.string() }).nullable() })) }).nullable(),
});
export type GitLabMr = z.infer<typeof mrSchema>;

type MrPage = Page<GitLabMr>;

/** A read's merge requests: its first page, and how its later pages are read. */
type PagedMrs = Paged<GitLabMr>;

const mrPageSchema = pageSchema(mrSchema);

const searchAnswerSchema = z.object({ data: z.object({ currentUser: z.object({ username: z.string() }).catchall(mrPageSchema) }) });
const searchPageSchema = z.object({ data: z.object({ currentUser: z.object({ page: mrPageSchema }) }) });
const parseSearchPage = (json: unknown): MrPage => searchPageSchema.parse(json).data.currentUser.page;

/** An INBOX_QUERIES answer: the reader's username, and each search's first page, with how its later pages are read. */
export function parseSearchAnswer(json: unknown): { username: string; searches: (PagedMrs & { name: SearchName })[] } {
  const { username, ...firstPages } = searchAnswerSchema.parse(json).data.currentUser;
  const searches = Object.entries(firstPages).map(([key, first]) => {
    const name = searchNameSchema.parse(key);
    return { name, first, later: { query: SEARCH_PAGE_QUERIES[name], parse: parseSearchPage } };
  });
  return { username, searches };
}

// A project the reader can no longer see reads as null.
const stackAnswerSchema = z.object({ data: z.object({ project: z.record(stackNameSchema, mrPageSchema).nullable() }) });
const stackPageSchema = z.object({ data: z.object({ project: z.object({ page: mrPageSchema }) }) });
const parseStackPage = (json: unknown): MrPage => stackPageSchema.parse(json).data.project.page;

/**
 * A STACK_CONTEXT_QUERY answer: the recently merged merge requests, all of them read, and the open
 * and locked ones' first pages, with how their later pages are read.
 */
export function parseStackAnswer(json: unknown): { merged: GitLabMr[]; paged: PagedMrs[] } {
  const { project } = stackAnswerSchema.parse(json).data;
  if (project === null) return { merged: [], paged: [] };
  const paged = (name: PagedStackName): PagedMrs => ({ first: project[name], later: { query: STACK_PAGE_QUERIES[name], parse: parseStackPage } });
  return { merged: project.merged.nodes, paged: [paged("open"), paged("locked")] };
}

/**
 * What one search found for the reader `username` in `repo` at `now` (epoch ms), in the section it
 * fills; a closed or merged one only if it closed or merged in the window.
 */
export function searchFinds(name: SearchName, mrs: GitLabMr[], username: string, repo: Repo, now: number): FoundPr[] {
  const { section, endedAt, awaitsReader } = SEARCHES[name];
  const kept = mrs.filter((mr) => (endedAt === undefined || endedRecently(mr[endedAt], now)) && (!awaitsReader || (!mr.draft && mr.author?.username !== username)));
  return kept.map((mr) => ({ section, pr: toForgePr(repo, mr) }));
}

/** The project's merge requests read for stack context, as stack-mates. */
export const stackMatesOf = (mrs: GitLabMr[], repo: Repo): ForgePr[] => mrs.map((mr) => toForgePr(repo, mr));

const toForgePr = (repo: Repo, mr: GitLabMr): ForgePr => ({
  repo,
  number: mr.iid,
  title: mr.title,
  // GitLab moves a deleted account's work to its "ghost" user.
  author: mr.author?.username ?? "ghost",
  state: prStateOf(mr),
  updatedAt: mr.updatedAt,
  mergedAt: mr.mergedAt,
  baseRefName: mr.targetBranch,
  headRefName: headRefOf(mr),
  // why not the pipeline's sha against the head: a merged-results pipeline runs on another commit.
  ciFailing: mr.headPipeline?.status === "FAILED",
  changesRequested: (mr.reviewers?.nodes ?? []).some((reviewer) => reviewer.mergeRequestInteraction?.reviewState === "REQUESTED_CHANGES"),
});
