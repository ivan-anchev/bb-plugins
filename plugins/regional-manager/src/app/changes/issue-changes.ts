import type { IssueRow } from "../../contract.ts";
import { hasChanges, type DiffStat } from "../../model/changes/diff-stat.ts";
import type { PrSnapshot } from "../../model/verdict/pr.ts";
import { useLiveChanges, type LiveChanges } from "./live-changes.ts";

type ChangesSource = "live" | "pr" | "handoff";

export type IssueChanges = { stat: DiffStat; source: ChangesSource };

export function useIssueChanges(issue: IssueRow): IssueChanges | null {
  const fromPr = prChanges(issue.pr);
  const { live } = useLiveChanges(fromPr === null ? (issue.agent?.environmentId ?? null) : null);
  const counted = fromPr ?? liveOrHandoff(live, issue.changesAtHandoff);
  return counted !== null && hasChanges(counted.stat) ? counted : null;
}

function prChanges(pr: PrSnapshot | null): IssueChanges | null {
  if (pr === null || pr.state === "closed" || pr.diff === null) return null;
  return { stat: pr.diff, source: "pr" };
}

function liveOrHandoff(live: LiveChanges, atHandoff: DiffStat | null): IssueChanges | null {
  const fromHandoff: IssueChanges | null = atHandoff === null ? null : { stat: atHandoff, source: "handoff" };
  switch (live.kind) {
    case "loading":
      return null;
    case "read":
      return live.stat === null ? fromHandoff : { stat: live.stat, source: "live" };
    case "unreadable":
      return fromHandoff;
    default:
      return live satisfies never;
  }
}
