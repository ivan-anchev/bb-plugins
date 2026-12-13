// What a merge request's comments need besides its notes, from GitLab's GraphQL API in one
// document: the commits GitLab diffs it by, the files it changes, who wrote it, who reviews it,
// whether the reader may approve it, who is reading, and whether each author the notes name is a
// bot (REST notes carry no such flag). A later page of the reviewers or of those authors is a
// document of its own. glab-api.ts runs them. Pure.
//
// Measured on gitlab.com with `queryComplexity { score limit }`: the document scores 47, a later
// page of reviewers 15 and of authors 19, under GitLab's limit of 250 for an authenticated query.
import { z } from "zod";
import { commitShaSchema } from "../commit-sha.ts";
import { pageFields, pageSchema, type Paged } from "../graphql-page.ts";

// GitLab's largest page.
const PAGE = 100;

const USERS = (after: boolean) => `${after ? "page: " : ""}users(usernames: $usernames, first: ${PAGE}${after ? ", after: $after" : ""}) ${pageFields("username bot")}`;

const REVIEWERS = (after: boolean) => `${after ? "page: " : ""}reviewers(first: ${PAGE}${after ? ", after: $after" : ""}) ${pageFields("username")}`;

/** The merge request's facts and the first page of its reviewers and of the authors. Its variables are `projectPath`, `iid` and `usernames`. */
export const COMMENTS_QUERY = `query($projectPath: ID!, $iid: String!, $usernames: [String!]!) {
  currentUser { username bot }
  project(fullPath: $projectPath) {
    mergeRequest(iid: $iid) {
      webUrl
      author { username }
      userPermissions { canApprove }
      diffRefs { baseSha startSha headSha }
      diffStats { path }
      ${REVIEWERS(false)}
    }
  }
  ${USERS(false)}
}`;

/** A later page of the authors; its variables are `usernames` and `after`. */
const USERS_PAGE_QUERY = `query($usernames: [String!]!, $after: String!) {
  ${USERS(true)}
}`;

/** A later page of the reviewers; its variables are `projectPath`, `iid` and `after`. */
const REVIEWERS_PAGE_QUERY = `query($projectPath: ID!, $iid: String!, $after: String!) {
  project(fullPath: $projectPath) {
    mergeRequest(iid: $iid) {
      ${REVIEWERS(true)}
    }
  }
}`;

const userSchema = z.object({ username: z.string(), bot: z.boolean() });
export type GitLabUser = z.infer<typeof userSchema>;

const reviewerSchema = z.object({ username: z.string() });

const mrSchema = z.object({
  webUrl: z.string(),
  // A deleted account's merge request has no author.
  author: z.object({ username: z.string() }).nullable(),
  userPermissions: z.object({ canApprove: z.boolean() }),
  // GitLab hasn't worked out the merge request's diff yet; it does so moments after a push.
  diffRefs: z.object({ baseSha: commitShaSchema, startSha: commitShaSchema, headSha: commitShaSchema }).nullable(),
  diffStats: z.array(z.object({ path: z.string() })),
  reviewers: pageSchema(reviewerSchema),
});
type MrFacts = Omit<z.infer<typeof mrSchema>, "reviewers">;

// A project the reader can't see, or a merge request it doesn't have, reads as null.
const answerSchema = z.object({
  data: z.object({
    currentUser: userSchema,
    project: z.object({ mergeRequest: mrSchema.nullable() }).nullable(),
    users: pageSchema(userSchema),
  }),
});

const usersPageSchema = z.object({ data: z.object({ page: pageSchema(userSchema) }) });

const reviewersPageSchema = z.object({ data: z.object({ project: z.object({ mergeRequest: z.object({ page: pageSchema(reviewerSchema) }) }) }) });

type CommentsAnswer = { reader: GitLabUser; mr: (MrFacts & { reviewers: Paged<{ username: string }> }) | null; authors: Paged<GitLabUser> };

/** A COMMENTS_QUERY answer: the reader, the merge request with its reviewers' pages (null when there is none the reader can see), and its authors' pages. */
export function parseCommentsAnswer(json: unknown): CommentsAnswer {
  const { currentUser, project, users } = answerSchema.parse(json).data;
  const mr = project?.mergeRequest ?? null;
  return {
    reader: currentUser,
    mr: mr === null ? null : { ...mr, reviewers: { first: mr.reviewers, later: { query: REVIEWERS_PAGE_QUERY, parse: (page) => reviewersPageSchema.parse(page).data.project.mergeRequest.page } } },
    authors: { first: users, later: { query: USERS_PAGE_QUERY, parse: (page) => usersPageSchema.parse(page).data.page } },
  };
}
