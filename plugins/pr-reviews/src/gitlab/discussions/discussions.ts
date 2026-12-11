// A merge request's comments: its discussions and the reader's draft notes from GitLab's REST API,
// every page, then one GraphQL read for what the notes don't say (the diff's commits and files, who
// wrote and who reviews the merge request, who is reading and whether they may approve it, and which
// authors are bots).
import type { PrComments } from "../../comments/timeline-schema.ts";
import type { Repo } from "../../forge/repo.ts";
import { allNodes, allPages, gitlabProject, graphql } from "../glab-api.ts";
import { mrSegments, noSuchMr, stillPreparing } from "../merge-request.ts";
import { COMMENTS_QUERY, parseCommentsAnswer } from "./comments-query.ts";
import { discussionSchema, draftNoteSchema, type Discussion } from "./notes.ts";
import { toPrComments } from "./to-comments.ts";

export async function readPrComments(repo: Repo, number: number): Promise<PrComments> {
  const { host, path } = gitlabProject(repo);
  const mr = mrSegments(path, number);
  const [discussions, drafts] = await Promise.all([allPages(host, [...mr, "discussions"], {}, discussionSchema), allPages(host, [...mr, "draft_notes"], {}, draftNoteSchema)]);
  const usernames = authorsOf(discussions);
  const { reader, mr: facts, authors } = await graphql(host, COMMENTS_QUERY, { projectPath: path, iid: String(number), usernames }, parseCommentsAnswer);
  if (facts === null) throw noSuchMr(number, path);
  if (facts.diffRefs === null) throw stillPreparing();
  const [users, reviewers] = await Promise.all([allNodes(host, { usernames }, authors), allNodes(host, { projectPath: path, iid: String(number) }, facts.reviewers)]);
  return toPrComments(discussions, drafts, {
    webUrl: facts.webUrl,
    author: facts.author?.username ?? null,
    diffRefs: facts.diffRefs,
    changedPaths: facts.diffStats.map((file) => file.path),
    reader,
    canApprove: facts.userPermissions.canApprove,
    reviewers: new Set(reviewers.map((reviewer) => reviewer.username)),
    bots: new Map(users.map((user) => [user.username, user.bot])),
  });
}

// Everyone who wrote a note a person can write; GitLab writes the system notes itself.
const authorsOf = (discussions: readonly Discussion[]): string[] => [
  ...new Set(discussions.flatMap((discussion) => discussion.notes.filter((note) => !note.system).map((note) => note.author.username))),
];
