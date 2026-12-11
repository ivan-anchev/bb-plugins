// A merge request's page: its detail, its diff pinned to the commits GitLab diffs it by, and a
// file's text at one of them.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { PrDetail } from "../../contract.ts";
import type { PrDiffSnapshot } from "../../forge/pr.ts";
import type { Repo } from "../../forge/repo.ts";
import { restEndpoint } from "../endpoint.ts";
import { allNodes, gitlabProject, glabRead, graphql } from "../glab-api.ts";
import { commitShaSchema } from "../commit-sha.ts";
import { mrSegments, noSuchMr, stillPreparing } from "../merge-request.ts";
import { pinnedDiffOf } from "../pinned-diff.ts";
import { MR_DETAIL_QUERY, parseMrDetailAnswer, toPrDetail } from "./detail.ts";

export async function viewPr(repo: Repo, number: number): Promise<PrDetail> {
  const { host, path } = gitlabProject(repo);
  const variables = { projectPath: path, iid: String(number) };
  const read = await graphql(host, MR_DETAIL_QUERY, variables, parseMrDetailAnswer);
  if (read === null) throw noSuchMr(number, path);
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

/** The merge request's diff, pinned to the commits GitLab diffs it by (pinned-diff.ts). */
export async function snapshotPrDiff(repo: Repo, number: number): Promise<PrDiffSnapshot> {
  const { host, path } = gitlabProject(repo);
  const { refs, diff } = await pinnedDiffOf(host, mrSegments(path, number));
  return { headSha: refs.headSha, baseSha: refs.baseSha, diff };
}

/** The text of the file at `path` in commit `sha`. The path is one segment, every `/` in it encoded. */
export async function readFileAt(repo: Repo, sha: string, path: string): Promise<string> {
  if (!commitShaSchema.safeParse(sha).success) throw new Refusal({ code: "invalid", message: "That isn't a commit's full sha." });
  const { host, path: project } = gitlabProject(repo);
  return glabRead(host, [restEndpoint(["projects", project, "repository", "files", path, "raw"], { ref: sha })]);
}
