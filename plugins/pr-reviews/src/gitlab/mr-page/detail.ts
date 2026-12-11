// A merge request as its page shows it, from GitLab's GraphQL API: one document for the merge
// request and the first page of each list on it, and one per list for its later pages. glab.ts runs
// them and follows each list to its last page. Pure.
//
// Measured on gitlab.com with `queryComplexity { score limit }`: the detail document scores 67 and
// a list's later page 17 at most, under GitLab's limit of 250 for an authenticated query.
import { z } from "zod";
import type { Check, CheckOutcome, PrDetail, Reviewer, ReviewerStatus } from "../../contract.ts";
import { pageFields, pageSchema, type Page, type Paged } from "../graphql-page.ts";
import { headRefOf, mrStateSchema, prStateOf } from "../merge-request.ts";
import { commitShaSchema } from "../commit-sha.ts";

// GitLab's largest page.
const PAGE = 100;

// GitLab adds review states and pipeline statuses over time. One this plugin doesn't know yet is
// awaiting, or pending, so it neither fails the page read nor counts as a verdict.
const reviewStateSchema = z.enum(["UNREVIEWED", "REVIEW_STARTED", "REVIEWED", "REQUESTED_CHANGES", "APPROVED", "UNAPPROVED"]).catch("UNREVIEWED");
const pipelineStatusSchema = z
  .enum(["CREATED", "WAITING_FOR_RESOURCE", "PREPARING", "WAITING_FOR_CALLBACK", "PENDING", "RUNNING", "CANCELING", "MANUAL", "SCHEDULED", "SUCCESS", "SKIPPED", "FAILED", "CANCELED"])
  .catch("PENDING");

const labelNode = z.object({ title: z.string(), color: z.string() });
const reviewerNode = z.object({ username: z.string(), mergeRequestInteraction: z.object({ reviewState: reviewStateSchema }).nullable() });
const userNode = z.object({ username: z.string() });
const commitNode = z.object({ sha: commitShaSchema });

/** Each list on a merge request, and the fields of its nodes. */
const LIST_FIELDS = { labels: "title color", reviewers: "username mergeRequestInteraction { reviewState }", approvedBy: "username", commits: "sha" } as const;
type ListName = keyof typeof LIST_FIELDS;

const listRead = (name: ListName, after: boolean) =>
  `${after ? "page" : name}: ${name}(first: ${PAGE}${after ? ", after: $after" : ""}) ${pageFields(LIST_FIELDS[name])}`;

const document = (fields: string, after: boolean) =>
  `query($projectPath: ID!, $iid: String!${after ? ", $after: String!" : ""}) {\n  project(fullPath: $projectPath) {\n    mergeRequest(iid: $iid) {\n      ${fields}\n    }\n  }\n}`;

/** The merge request, with the first page of each list. Its variables are `projectPath` and `iid`. */
export const MR_DETAIL_QUERY = document(
  [
    "iid title description webUrl createdAt updatedAt draft state diffHeadSha conflicts",
    "sourceBranch targetBranch sourceProjectId targetProjectId sourceProject { fullPath }",
    "author { username } diffStatsSummary { additions deletions } headPipeline { status path }",
    listRead("labels", false),
    listRead("reviewers", false),
    listRead("approvedBy", false),
    listRead("commits", false),
  ].join("\n      "),
  false,
);

/** Each list's later pages, one document per list; a page also takes `after`. */
const MR_LIST_PAGE_QUERIES = {
  labels: document(listRead("labels", true), true),
  reviewers: document(listRead("reviewers", true), true),
  approvedBy: document(listRead("approvedBy", true), true),
  commits: document(listRead("commits", true), true),
} as const satisfies Record<ListName, string>;

const mrSchema = z.object({
  iid: z.string().regex(/^\d+$/).transform(Number),
  title: z.string(),
  description: z.string().nullable(),
  webUrl: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  draft: z.boolean(),
  state: mrStateSchema,
  // GitLab hasn't worked out the merge request's diff yet; it does so moments after a push.
  diffHeadSha: commitShaSchema.nullable(),
  conflicts: z.boolean(),
  sourceBranch: z.string(),
  targetBranch: z.string(),
  sourceProjectId: z.number().nullable(),
  targetProjectId: z.number(),
  sourceProject: z.object({ fullPath: z.string() }).nullable(),
  // A deleted account's merge request has no author.
  author: z.object({ username: z.string() }).nullable(),
  diffStatsSummary: z.object({ additions: z.number(), deletions: z.number() }).nullable(),
  // why a leading single `/`: the page is on the host the read went to, never one the path names.
  headPipeline: z.object({ status: pipelineStatusSchema, path: z.string().regex(/^\/(?!\/)/) }).nullable(),
  labels: pageSchema(labelNode),
  reviewers: pageSchema(reviewerNode),
  approvedBy: pageSchema(userNode),
  commits: pageSchema(commitNode),
});
type GitLabMrDetail = z.infer<typeof mrSchema>;

// A project the reader can't see, or a merge request it doesn't have, reads as null.
const detailAnswerSchema = z.object({ data: z.object({ project: z.object({ mergeRequest: mrSchema.nullable() }).nullable() }) });

/** The merge request a detail read found, and each of its lists' first page with how the later pages are read. */
type MrDetailRead = ReturnType<typeof detailRead>;

/** A MR_DETAIL_QUERY answer; null when there is no such merge request the reader can see. */
export function parseMrDetailAnswer(json: unknown): MrDetailRead | null {
  const mr = detailAnswerSchema.parse(json).data.project?.mergeRequest ?? null;
  return mr === null ? null : detailRead(mr);
}

const detailRead = (mr: GitLabMrDetail) => ({
  mr,
  lists: {
    labels: pagedList("labels", labelNode, mr.labels),
    reviewers: pagedList("reviewers", reviewerNode, mr.reviewers),
    approvedBy: pagedList("approvedBy", userNode, mr.approvedBy),
    commits: pagedList("commits", commitNode, mr.commits),
  },
});

function pagedList<T extends z.ZodType>(name: ListName, node: T, first: Page<z.output<T>>): Paged<z.output<T>> {
  const answer = z.object({ data: z.object({ project: z.object({ mergeRequest: z.object({ page: pageSchema(node) }) }) }) });
  return { first, later: { query: MR_LIST_PAGE_QUERIES[name], parse: (json) => answer.parse(json).data.project.mergeRequest.page } };
}

/** Every node of each list, read to its last page. */
type MrLists = { [Name in keyof MrDetailRead["lists"]]: MrDetailRead["lists"][Name]["first"]["nodes"] };

const REVIEW_STATUS: Record<z.infer<typeof reviewStateSchema>, ReviewerStatus> = {
  APPROVED: "approved",
  REQUESTED_CHANGES: "changes-requested",
  REVIEWED: "commented",
  UNREVIEWED: "awaiting",
  REVIEW_STARTED: "awaiting",
  UNAPPROVED: "awaiting",
};

// Skipped jobs don't block a merge, and a canceled pipeline never passed, as github/checks.ts
// folds a skipped and a cancelled run. Every pipeline still on its way is pending.
const PIPELINE_OUTCOME: Record<z.infer<typeof pipelineStatusSchema>, CheckOutcome> = {
  SUCCESS: "passing",
  SKIPPED: "passing",
  FAILED: "failing",
  CANCELED: "failing",
  CREATED: "pending",
  WAITING_FOR_RESOURCE: "pending",
  PREPARING: "pending",
  WAITING_FOR_CALLBACK: "pending",
  PENDING: "pending",
  RUNNING: "pending",
  CANCELING: "pending",
  MANUAL: "pending",
  SCHEDULED: "pending",
};

/** The merge request on `host` as the canonical PR, its head `headSha`. */
export function toPrDetail(host: string, mr: GitLabMrDetail, lists: MrLists, headSha: string, stats: { additions: number; deletions: number }): PrDetail {
  return {
    number: mr.iid,
    title: mr.title,
    // GitLab moves a deleted account's work to its "ghost" user.
    author: mr.author?.username ?? "ghost",
    updatedAt: mr.updatedAt,
    headSha,
    createdAt: mr.createdAt,
    body: mr.description ?? "",
    url: mr.webUrl,
    headRefName: headRefOf(mr),
    baseRefName: mr.targetBranch,
    state: prStateOf(mr),
    // GitLab lists them newest first.
    commits: lists.commits.map((commit) => commit.sha).reverse(),
    additions: stats.additions,
    deletions: stats.deletions,
    // why not the pipeline's sha against the head: a merged-results pipeline runs on another commit.
    checks: mr.headPipeline === null ? [] : [pipelineCheck(host, mr.headPipeline)],
    reviewers: reviewersOf(lists),
    labels: lists.labels.map(({ title, color }) => ({ name: title, color })),
    // Merging stays on GitLab, so the page offers no method.
    mergeMethods: [],
    conflicting: mr.conflicts,
  };
}

const pipelineCheck = (host: string, { status, path }: NonNullable<GitLabMrDetail["headPipeline"]>): Check => ({
  name: "Pipeline",
  outcome: PIPELINE_OUTCOME[status],
  url: `https://${host}${path}`,
});

/** The reviewers in GitLab's order, each where their review stands, then everyone else who approved. */
function reviewersOf({ reviewers, approvedBy }: MrLists): Reviewer[] {
  const asked = reviewers.map(({ username, mergeRequestInteraction }): Reviewer => ({ kind: "user", login: username, status: REVIEW_STATUS[mergeRequestInteraction?.reviewState ?? "UNREVIEWED"] }));
  const logins = new Set(reviewers.map((reviewer) => reviewer.username));
  const approvers = approvedBy.filter(({ username }) => !logins.has(username)).map(({ username }): Reviewer => ({ kind: "user", login: username, status: "approved" }));
  return [...asked, ...approvers];
}
