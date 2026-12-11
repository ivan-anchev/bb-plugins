// What a merge request's comments need besides its notes, from GitLab's GraphQL API in one
// document: the commits GitLab diffs it by, the files it changes, who wrote it, who is reading, and
// whether each author the notes name is a bot (REST notes carry no such flag). A later page of
// those authors is one document of its own. glab-api.ts runs them. Pure.
//
// Measured on gitlab.com with `queryComplexity { score limit }`: the document scores 34 and a later
// page of authors 19, under GitLab's limit of 250 for an authenticated query.
import { z } from "zod";
import { commitShaSchema } from "../commit-sha.ts";
import { pageFields, pageSchema, type Paged } from "../graphql-page.ts";

// GitLab's largest page.
const PAGE = 100;

const USERS = (after: boolean) => `${after ? "page: " : ""}users(usernames: $usernames, first: ${PAGE}${after ? ", after: $after" : ""}) ${pageFields("username bot")}`;

/** The merge request's facts and the first page of the authors. Its variables are `projectPath`, `iid` and `usernames`. */
export const COMMENTS_QUERY = `query($projectPath: ID!, $iid: String!, $usernames: [String!]!) {
  currentUser { username bot }
  project(fullPath: $projectPath) {
    mergeRequest(iid: $iid) {
      webUrl
      author { username }
      diffRefs { baseSha startSha headSha }
      diffStats { path }
    }
  }
  ${USERS(false)}
}`;

/** A later page of the authors; its variables are `usernames` and `after`. */
const USERS_PAGE_QUERY = `query($usernames: [String!]!, $after: String!) {
  ${USERS(true)}
}`;

const userSchema = z.object({ username: z.string(), bot: z.boolean() });
export type GitLabUser = z.infer<typeof userSchema>;

const mrSchema = z.object({
  webUrl: z.string(),
  // A deleted account's merge request has no author.
  author: z.object({ username: z.string() }).nullable(),
  // GitLab hasn't worked out the merge request's diff yet; it does so moments after a push.
  diffRefs: z.object({ baseSha: commitShaSchema, startSha: commitShaSchema, headSha: commitShaSchema }).nullable(),
  diffStats: z.array(z.object({ path: z.string() })),
});
type MrFacts = z.infer<typeof mrSchema>;

// A project the reader can't see, or a merge request it doesn't have, reads as null.
const answerSchema = z.object({
  data: z.object({
    currentUser: userSchema,
    project: z.object({ mergeRequest: mrSchema.nullable() }).nullable(),
    users: pageSchema(userSchema),
  }),
});

const usersPageSchema = z.object({ data: z.object({ page: pageSchema(userSchema) }) });

/** A COMMENTS_QUERY answer: the reader, the merge request (null when there is none the reader can see), and its authors' pages. */
export function parseCommentsAnswer(json: unknown): { reader: GitLabUser; mr: MrFacts | null; authors: Paged<GitLabUser> } {
  const { currentUser, project, users } = answerSchema.parse(json).data;
  return {
    reader: currentUser,
    mr: project?.mergeRequest ?? null,
    authors: { first: users, later: { query: USERS_PAGE_QUERY, parse: (page) => usersPageSchema.parse(page).data.page } },
  };
}
