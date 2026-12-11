// Where a merge request is, what every read of one makes of its state and its source branch, the
// same in the sidebar and on its page, and the refusals of a read of one that isn't there or isn't
// ready. Pure.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { PrState } from "../contract.ts";
import type { Segment } from "./endpoint.ts";

/** The REST endpoint of merge request !`number` in project `path`, as segments. */
export const mrSegments = (path: string, number: number): Segment[] => ["projects", path, "merge_requests", number];

/** Its page on `host`, where GitLab shows it: a note's page is this with `#note_<id>`. */
export const mrWebUrl = (host: string, path: string, number: number): string => `https://${host}/${path}/-/merge_requests/${number}`;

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

/** The refusal of a read of merge request !`number` in project `path`, which the reader can't see or GitLab doesn't have. */
export const noSuchMr = (number: number, path: string) => new Refusal({ code: "not_found", message: `GitLab has no merge request !${number} in ${path} that you can see.` });

/** The refusal of a read GitLab can't answer until it has worked out the merge request's diff, moments after a push. */
export const stillPreparing = () => new Refusal({ code: "conflict", message: "GitLab is still preparing this diff. Try again in a moment." });
