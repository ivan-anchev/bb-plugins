// The sidebar's reads of a GitLab project: its open merge requests, and those the sidebar's
// searches find with the open and recently merged ones that hold their stack-mates.
import { z } from "zod";
import type { PrSummary } from "../../contract.ts";
import type { ForgePr, FoundPr } from "../../forge/pr.ts";
import type { Repo } from "../../forge/repo.ts";
import { allNodes, allPages, gitlabProject, graphql } from "../glab-api.ts";
import { INBOX_QUERIES, inboxVariables, parseSearchAnswer, parseStackAnswer, searchFinds, STACK_CONTEXT_QUERY, stackMatesOf } from "./inbox.ts";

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
