import type { IssueRow } from "../../../../contract.ts";
import { prName } from "../../../../model/verdict/pr.ts";
import { changesWords, countWord, filesWord, LineCounts, signedLines } from "../../../changes/diff-counts.tsx";
import { useIssueChanges, type IssueChanges } from "../../../changes/issue-changes.ts";
import { useOpenChanges } from "../../../changes/open-changes.ts";
import type { HoverCards } from "../../issue/hover-card/use-hover-card.ts";
import { Tipped } from "./property-tip.tsx";

type ChangesBadgeProps = { issue: IssueRow; tips: HoverCards };

export function ChangesBadge({ issue, tips }: ChangesBadgeProps) {
  const changes = useIssueChanges(issue);
  const open = useOpenChanges(issue);
  if (changes === null) return null;
  const { stat } = changes;
  const source = sourceWords(issue, changes);
  return (
    <Tipped tips={tips} tipKey="changes" name="Changes" text={`${filesWord(stat.fileCount)} · ${signedLines(stat)} · ${source}`}>
      <button type="button" className="rmi-changes-badge" onClick={() => open()} aria-label={`${changesWords(stat)}, ${source}`}>
        <FileDiffGlyph />
        <span className="rmi-changes-files">{countWord(stat.fileCount)}</span>
        <LineCounts lines={stat} />
      </button>
    </Tipped>
  );
}

function FileDiffGlyph() {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M9 10h6M12 7v6M9 17h6" />
    </svg>
  );
}

function sourceWords(issue: IssueRow, { source }: IssueChanges): string {
  switch (source) {
    case "live":
      return "live";
    case "pr":
      return issue.pr === null ? "on its pull request" : `on ${prName(issue.pr)}`;
    case "handoff":
      return "at its last done handoff";
    default:
      return source satisfies never;
  }
}
