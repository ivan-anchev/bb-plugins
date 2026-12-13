// A merge request's diff pinned to the three commits GitLab diffs it by, as the page reads it and as
// a comment is placed on it: GitLab serves the diff by the commits it holds at that moment and takes
// none, so it is read between two reads of those commits and kept only when they agree.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { commitShaSchema } from "./commit-sha.ts";
import { restEndpoint, type Segment } from "./endpoint.ts";
import { glabApi, glabRead } from "./glab-api.ts";
import { stillPreparing } from "./merge-request.ts";

/** The three commits GitLab diffs a merge request by: the base it diffs from, the target branch's commit when the diff was made, and the head. */
export type DiffRefs = { baseSha: string; startSha: string; headSha: string };

const mrRefsSchema = z.object({
  diff_refs: z
    .object({ base_sha: commitShaSchema, start_sha: commitShaSchema, head_sha: commitShaSchema })
    .transform((refs): DiffRefs => ({ baseSha: refs.base_sha, startSha: refs.start_sha, headSha: refs.head_sha }))
    .nullable(),
});

/**
 * `raw_diffs`, the merge request's diff as git prints it, and the commits it is between. The base
 * is an ancestor of the head, so `git diff base...head` gives the same hunks. `mr` names the merge
 * request's endpoint.
 */
export async function pinnedDiffOf(host: string, mr: Segment[]): Promise<{ refs: DiffRefs; diff: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await diffRefsOf(host, mr);
    const diff = await glabRead(host, [restEndpoint([...mr, "raw_diffs"])]);
    const after = await diffRefsOf(host, mr);
    if (sameRefs(before, after)) return { refs: before, diff };
  }
  throw new Refusal({ code: "conflict", message: "The merge request is being pushed to right now. Try again in a moment." });
}

async function diffRefsOf(host: string, mr: Segment[]): Promise<DiffRefs> {
  const { diff_refs } = await glabApi(host, [restEndpoint(mr)], mrRefsSchema.parse);
  if (diff_refs === null) throw stillPreparing();
  return diff_refs;
}

const sameRefs = (one: DiffRefs, other: DiffRefs) => one.baseSha === other.baseSha && one.headSha === other.headSha && one.startSha === other.startSha;
