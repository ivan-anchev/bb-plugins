// A merge request's page: its detail, its diff pinned to the commits GitLab diffs it by, and a
// file's text at one of them.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { PrDetail } from "../../contract.ts";
import type { PrDiffSnapshot } from "../../forge/pr.ts";
import type { Repo } from "../../forge/repo.ts";
import { restEndpoint, type Segment } from "../endpoint.ts";
import { allNodes, gitlabProject, glabApi, glabRead, graphql } from "../glab-api.ts";
import { commitShaSchema } from "./commit-sha.ts";
import { MR_DETAIL_QUERY, parseMrDetailAnswer, toPrDetail } from "./detail.ts";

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
const diffRefsSchema = z.object({ base_sha: commitShaSchema, head_sha: commitShaSchema, start_sha: commitShaSchema });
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

/** The text of the file at `path` in commit `sha`. The path is one segment, every `/` in it encoded. */
export async function readFileAt(repo: Repo, sha: string, path: string): Promise<string> {
  if (!commitShaSchema.safeParse(sha).success) throw new Refusal({ code: "invalid", message: "That isn't a commit's full sha." });
  const { host, path: project } = gitlabProject(repo);
  return glabRead(host, [restEndpoint(["projects", project, "repository", "files", path, "raw"], { ref: sha })]);
}
