import { experimental_useRpcKeyedQuery as useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import type { DiffStat } from "../../model/changes/diff-stat.ts";
import { changesTargetOf, GIT_PLUGIN, gitPlugin, statusRowSchema, type ChangesTarget } from "../../model/changes/git-plugin.ts";

export type LiveChanges =
  | { kind: "loading" }
  | { kind: "read"; environmentId: string; stat: DiffStat | null; target: ChangesTarget }
  | { kind: "unreadable"; reason: string };

export function useLiveChanges(environmentId: string | null): { live: LiveChanges; retry(): void } {
  const read = useRpcKeyedQuery({ pluginId: GIT_PLUGIN, contract: gitPlugin, method: "status", keys: environmentId === null ? [] : [environmentId] });
  const retry = () => void read.refetch();
  if (environmentId === null) return { live: { kind: "unreadable", reason: "it has no environment" }, retry };
  if (read.error !== null) return { live: { kind: "unreadable", reason: read.error.message }, retry };
  const row = read.data?.[environmentId];
  return { live: row === undefined ? { kind: "loading" } : liveOf(environmentId, row), retry };
}

function liveOf(environmentId: string, raw: unknown): LiveChanges {
  const parsed = statusRowSchema.safeParse(raw);
  if (!parsed.success) return unreadable("bb's git plugin answered in a shape this plugin can't read");
  const row = parsed.data;
  switch (row.outcome) {
    case "available":
      return { kind: "read", environmentId, stat: row.workspace.allChanges, target: changesTargetOf(row.workspace.mergeBase) };
    case "not_applicable":
      return unreadable("its environment is not a git repository");
    case "unavailable":
      return unreadable(row.failure.message);
    case "failed":
      return unreadable(row.message);
    case "unreadable":
      return unreadable(`bb's git plugin answered "${row.answered}" in a shape this plugin can't read`);
    default:
      return row satisfies never;
  }
}

const unreadable = (reason: string): LiveChanges => ({ kind: "unreadable", reason });
