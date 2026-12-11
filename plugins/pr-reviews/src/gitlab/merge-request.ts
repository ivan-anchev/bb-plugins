// What every read of a merge request makes of its state and its source branch, the same in the
// sidebar and on its page. Pure.
import { z } from "zod";
import type { PrState } from "../contract.ts";

/** GitLab lists a merge request that is being merged as `locked`, apart from `opened`; both are open. */
export const mrStateSchema = z.enum(["opened", "locked", "closed", "merged"]);

const STATE: Record<z.infer<typeof mrStateSchema>, Exclude<PrState, "DRAFT">> = { opened: "OPEN", locked: "OPEN", closed: "CLOSED", merged: "MERGED" };

/** A closed merge request can still be marked draft; it reads as closed, as on GitLab. */
export function prStateOf({ state, draft }: { state: z.infer<typeof mrStateSchema>; draft: boolean }): PrState {
  return STATE[state] === "OPEN" && draft ? "DRAFT" : STATE[state];
}

type Source = { sourceBranch: string; sourceProjectId: number | null; targetProjectId: number; sourceProject: { fullPath: string } | null };

/**
 * The branch a merge request merges from. A fork's branch is in another project, so it reads
 * `<project path>:<branch>`, which no branch name can be (git refuses `:` in one), and so it is
 * never another merge request's base. A fork the reader can't see, or one that was deleted, has no
 * project.
 */
export function headRefOf(mr: Source): string {
  if (mr.sourceProjectId === mr.targetProjectId) return mr.sourceBranch;
  return `${mr.sourceProject?.fullPath ?? "a fork you can't see"}:${mr.sourceBranch}`;
}
