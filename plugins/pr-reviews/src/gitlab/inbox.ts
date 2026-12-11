// The sidebar's merge requests as GitLab's GraphQL API serves them, one project at a time: the
// reader's authored and review-requested merge requests, each search scoped to the project by
// `projectPath`, and the project's open and recently merged ones, which hold the found ones'
// stack-mates. glab.ts runs the queries. Pure.
//
// The searches are split over two documents, and the stack-mates are a third, so that each scores
// under GitLab's limit of 250 for an authenticated query. Measured on gitlab.com with
// `queryComplexity { score limit }`: authored 221, review 149, stack-mates 119.
import { z } from "zod";
import type { PrState, SectionKey } from "../contract.ts";
import { endedRecently, windowOpensAt, type ForgePr, type FoundPr } from "../forge/pr.ts";
import type { Repo } from "../forge/repo.ts";

// GitLab's largest page. A search past it reads its most recently updated 100.
const FIRST = 100;
// How many of a project's merged merge requests to read for stack-mates, as GitHub's stack context.
const RECENTLY_MERGED = 20;

const MR_FIELDS = `fragment InboxMr on MergeRequest {
  iid title draft state updatedAt mergedAt closedAt sourceBranch targetBranch sourceProjectId targetProjectId
  sourceProject { fullPath } author { username } headPipeline { status }
  reviewers { nodes { mergeRequestInteraction { reviewState } } } }`;

const searchNameSchema = z.enum(["authoredOpen", "authoredClosed", "authoredMerged", "review", "reviewMerged"]);
type SearchName = z.infer<typeof searchNameSchema>;

type Search = {
  section: SectionKey;
  field: "authoredMergeRequests" | "reviewRequestedMergeRequests";
  filter: string;
  /** A closed or merged search's end, which must be in the sidebar's window. */
  endedAt?: "closedAt" | "mergedAt";
  /** Needs my review: not a draft, and not the reader's own. */
  awaitsReader?: true;
};

/**
 * Each search, the section it fills and its filter. Closing a merge request updates it, so the closed
 * search asks for those updated in the window, and parseInboxSearch cuts them to the ones closed in it.
 */
const SEARCHES: Record<SearchName, Search> = {
  authoredOpen: { section: "authored", field: "authoredMergeRequests", filter: "state: opened" },
  authoredClosed: { section: "authored", field: "authoredMergeRequests", filter: "state: closed, updatedAfter: $since", endedAt: "closedAt" },
  authoredMerged: { section: "merged", field: "authoredMergeRequests", filter: "state: merged, mergedAfter: $since", endedAt: "mergedAt" },
  review: { section: "review", field: "reviewRequestedMergeRequests", filter: "state: opened", awaitsReader: true },
  reviewMerged: { section: "merged", field: "reviewRequestedMergeRequests", filter: "state: merged, mergedAfter: $since", endedAt: "mergedAt" },
};

function searchDocument(names: SearchName[]): string {
  const searches = names.map((name) => {
    const { field, filter } = SEARCHES[name];
    return `${name}: ${field}(projectPath: $projectPath, ${filter}, first: ${FIRST}, sort: UPDATED_DESC) { nodes { ...InboxMr } }`;
  });
  return `${MR_FIELDS}\nquery($projectPath: String!, $since: Time!) {\n  currentUser {\n    username\n    ${searches.join("\n    ")}\n  }\n}`;
}

/** The section searches, each document's under GitLab's complexity limit. */
export const INBOX_QUERIES = [searchDocument(["authoredOpen", "authoredClosed", "authoredMerged"]), searchDocument(["review", "reviewMerged"])];

/** A project's open and recently merged merge requests, which hold the found ones' stack-mates. */
export const STACK_CONTEXT_QUERY = `${MR_FIELDS}
query($projectPath: ID!) {
  project(fullPath: $projectPath) {
    open: mergeRequests(state: opened, first: ${FIRST}, sort: UPDATED_DESC) { nodes { ...InboxMr } }
    merged: mergeRequests(state: merged, first: ${RECENTLY_MERGED}, sort: MERGED_AT_DESC) { nodes { ...InboxMr } }
  }
}`;

/** INBOX_QUERIES' variables for the project at `path`, at `now` (epoch ms). */
export const inboxVariables = (path: string, now: number) => ({ projectPath: path, since: new Date(windowOpensAt(now)).toISOString() });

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
type GitLabMr = z.infer<typeof mrSchema>;

const nodesSchema = z.object({ nodes: z.array(mrSchema) });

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

const searchAnswerSchema = z.object({ data: z.object({ currentUser: z.object({ username: z.string() }).catchall(nodesSchema) }) });

/**
 * One of INBOX_QUERIES' responses for `repo` at `now` (epoch ms): every merge request found, with the
 * section of the search that found it; a closed or merged one only if it closed or merged in the window.
 */
export function parseInboxSearch(json: unknown, repo: Repo, now: number): FoundPr[] {
  const { username, ...found } = searchAnswerSchema.parse(json).data.currentUser;
  return Object.entries(found).flatMap(([name, { nodes }]) => {
    const { section, endedAt, awaitsReader } = SEARCHES[searchNameSchema.parse(name)];
    const kept = nodes.filter((mr) => (endedAt === undefined || endedRecently(mr[endedAt], now)) && (!awaitsReader || (!mr.draft && mr.author?.username !== username)));
    return kept.map((mr) => ({ section, pr: toForgePr(repo, mr) }));
  });
}

// A project the reader can no longer see reads as null.
const stackAnswerSchema = z.object({ data: z.object({ project: z.object({ open: nodesSchema, merged: nodesSchema }).nullable() }) });

/** STACK_CONTEXT_QUERY's response for `repo`: its open and recently merged merge requests. */
export function parseStackContext(json: unknown, repo: Repo): ForgePr[] {
  const { project } = stackAnswerSchema.parse(json).data;
  return project === null ? [] : [...project.open.nodes, ...project.merged.nodes].map((mr) => toForgePr(repo, mr));
}
