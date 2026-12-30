import { z } from "zod";
import { messageOf } from "../error-text.ts";
import type { DiffStat } from "../model/changes/diff-stat.ts";
import { GIT_PLUGIN, statusRowSchema, type StatusRow } from "../model/changes/git-plugin.ts";
import { checkoutOf, type CheckoutRead } from "../model/verdict/checkout.ts";

type ChangedFile = { path: string; status: string };

export type GitStatus =
  | { kind: "read"; branch: string | null; headSha: string | null; changedFiles: ChangedFile[]; changedFileCount: number; allChanges: DiffStat | null }
  | { kind: "not-git" }
  | { kind: "unread"; reason: string };

export type GitStatusBb = {
  sdk: { plugins: { callRpc<T>(args: { pluginId: string; method: string; input: { keys: string[] }; outputSchema: z.ZodType<T>; signal?: AbortSignal }): Promise<T> } };
};

export async function gitStatusOf(bb: GitStatusBb, environmentId: string, signal?: AbortSignal): Promise<GitStatus> {
  let rows: Record<string, StatusRow>;
  try {
    rows = await bb.sdk.plugins.callRpc({ pluginId: GIT_PLUGIN, method: "status", input: { keys: [environmentId] }, outputSchema: z.record(z.string(), statusRowSchema), signal });
  } catch (error) {
    return unread(messageOf(error));
  }
  const row: StatusRow | undefined = rows[environmentId];
  if (row === undefined) return unread("bb's git plugin returned no row for it");
  switch (row.outcome) {
    case "available": {
      const { checkout, workingTree, allChanges } = row.workspace;
      return { kind: "read", ...checkout, changedFiles: workingTree.files, changedFileCount: workingTree.fileCount, allChanges };
    }
    case "not_applicable":
      return { kind: "not-git" };
    case "unavailable":
      return unread(row.failure.message);
    case "failed":
      return unread(row.message);
    case "unreadable":
      return unread(`bb's git plugin answered "${row.answered}" in a shape this plugin can't read`);
    default:
      return row satisfies never;
  }
}

const unread = (reason: string): GitStatus => ({ kind: "unread", reason });

export function checkoutReadOf(status: GitStatus): CheckoutRead {
  switch (status.kind) {
    case "read":
      return status.headSha === null ? { kind: "unread", reason: "it named no commit checked out" } : { kind: "read", branch: status.branch, checkout: checkoutOf(status.headSha, status.changedFiles, status.changedFileCount) };
    case "not-git":
      return { kind: "unread", reason: "the environment is not a git repository" };
    case "unread":
      return status;
    default:
      return status satisfies never;
  }
}
