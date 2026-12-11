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
import type { PrState, SectionKey } from "../contract.ts";
import { endedRecently, windowOpensAt, type ForgePr, type FoundPr } from "../forge/pr.ts";
import type { Repo } from "../forge/repo.ts";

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

// A page: its merge requests, and where the next one starts when there is one.
const PAGE_FIELDS = "{ pageInfo { hasNextPage endCursor } nodes { ...InboxMr } }";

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

// Each search's later pages, one document per search.
const SEARCH_PAGE_QUERIES: Record<SearchName, string> = {
  authoredOpen: searchDocument(["authoredOpen"], true),
  authoredLocked: searchDocument(["authoredLocked"], true),
  authoredClosed: searchDocument(["authoredClosed"], true),
  authoredMerged: searchDocument(["authoredMerged"], true),
  review: searchDocument(["review"], true),
  reviewLocked: searchDocument(["reviewLocked"], true),
  reviewMerged: searchDocument(["reviewMerged"], true),
};

/** The variables of every search document for the project at `path`, at `now` (epoch ms); a later page adds `after`. */
export const inboxVariables = (path: string, now: number) => ({ projectPath: path, since: new Date(windowOpensAt(now)).toISOString() });

const stackNameSchema = z.enum(["open", "locked", "merged"]);
type StackName = z.infer<typeof stackNameSchema>;
type PagedStackName = Exclude<StackName, "merged">;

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

// The later pages of the project's open and locked merge requests, one document per read.
const STACK_PAGE_QUERIES: Record<PagedStackName, string> = { open: stackDocument(["open"], true), locked: stackDocument(["locked"], true) };

// GitLab adds pipeline statuses and review states over time, so both stay strings; only the ones the
// sidebar flags are compared against.
const mrSchema = z.object({
  iid: z.string().regex(/^\d+$/).transform(Number),
  title: z.string(),
  draft: z.boolean(),
  state: z.enum(["opened", "locked", "closed", "merged"]),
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

/** A page of merge requests, and the cursor of the next page; null on the last. */
type Page = { mrs: GitLabMr[]; next: string | null };

/** A read's first page, and how each page after it is read: a constant document, whose answer `parse` reads. */
export type Paged = { first: Page; later: { query: string; parse(json: unknown): Page } };

// why refuse more pages with no cursor: reading on would be impossible, and stopping would drop
// merge requests without a word, so the answer is unreadable instead.
const pageSchema = z
  .object({ pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }), nodes: z.array(mrSchema) })
  .refine(({ pageInfo }) => !pageInfo.hasNextPage || pageInfo.endCursor !== null, { message: "more pages follow, but no cursor says where", path: ["pageInfo", "endCursor"] })
  .transform(({ pageInfo, nodes }): Page => ({ mrs: nodes, next: pageInfo.hasNextPage ? pageInfo.endCursor : null }));

const searchAnswerSchema = z.object({ data: z.object({ currentUser: z.object({ username: z.string() }).catchall(pageSchema) }) });
const searchPageSchema = z.object({ data: z.object({ currentUser: z.object({ page: pageSchema }) }) });
const parseSearchPage = (json: unknown): Page => searchPageSchema.parse(json).data.currentUser.page;

/** An INBOX_QUERIES answer: the reader's username, and each search's first page, with how its later pages are read. */
export function parseSearchAnswer(json: unknown): { username: string; searches: (Paged & { name: SearchName })[] } {
  const { username, ...firstPages } = searchAnswerSchema.parse(json).data.currentUser;
  const searches = Object.entries(firstPages).map(([key, first]) => {
    const name = searchNameSchema.parse(key);
    return { name, first, later: { query: SEARCH_PAGE_QUERIES[name], parse: parseSearchPage } };
  });
  return { username, searches };
}

// A project the reader can no longer see reads as null.
const stackAnswerSchema = z.object({ data: z.object({ project: z.record(stackNameSchema, pageSchema).nullable() }) });
const stackPageSchema = z.object({ data: z.object({ project: z.object({ page: pageSchema }) }) });
const parseStackPage = (json: unknown): Page => stackPageSchema.parse(json).data.project.page;

/**
 * A STACK_CONTEXT_QUERY answer: the recently merged merge requests, all of them read, and the open
 * and locked ones' first pages, with how their later pages are read.
 */
export function parseStackAnswer(json: unknown): { merged: GitLabMr[]; paged: Paged[] } {
  const { project } = stackAnswerSchema.parse(json).data;
  if (project === null) return { merged: [], paged: [] };
  const paged = (name: PagedStackName): Paged => ({ first: project[name], later: { query: STACK_PAGE_QUERIES[name], parse: parseStackPage } });
  return { merged: project.merged.mrs, paged: [paged("open"), paged("locked")] };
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

const STATE: Record<GitLabMr["state"], Exclude<PrState, "DRAFT">> = { opened: "OPEN", locked: "OPEN", closed: "CLOSED", merged: "MERGED" };

const toForgePr = (repo: Repo, mr: GitLabMr): ForgePr => ({
  repo,
  number: mr.iid,
  title: mr.title,
  // GitLab moves a deleted account's work to its "ghost" user.
  author: mr.author?.username ?? "ghost",
  // A closed merge request can still be marked draft; it reads as closed, as on GitLab.
  state: STATE[mr.state] === "OPEN" && mr.draft ? "DRAFT" : STATE[mr.state],
  updatedAt: mr.updatedAt,
  mergedAt: mr.mergedAt,
  baseRefName: mr.targetBranch,
  headRefName: headOf(mr),
  // why not the pipeline's sha against the head: a merged-results pipeline runs on another commit.
  ciFailing: mr.headPipeline?.status === "FAILED",
  changesRequested: (mr.reviewers?.nodes ?? []).some((reviewer) => reviewer.mergeRequestInteraction?.reviewState === "REQUESTED_CHANGES"),
});

/**
 * The branch a merge request merges from. A fork's branch is in another project, so it reads
 * `<project path>:<branch>`, which no branch name can be (git refuses `:` in one), and so it is
 * never another merge request's base.
 */
function headOf(mr: GitLabMr): string {
  if (mr.sourceProjectId === mr.targetProjectId) return mr.sourceBranch;
  return `${mr.sourceProject?.fullPath ?? "a fork you can't see"}:${mr.sourceBranch}`;
}
