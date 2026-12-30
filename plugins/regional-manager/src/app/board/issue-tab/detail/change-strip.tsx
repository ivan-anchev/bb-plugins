import type { IssueRow } from "../../../../contract.ts";
import type { DiffStat } from "../../../../model/changes/diff-stat.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { prName } from "../../../../model/verdict/pr.ts";
import { changesWords, filesWord, LineCounts } from "../../../changes/diff-counts.tsx";
import { useIssueChanges, type IssueChanges } from "../../../changes/issue-changes.ts";
import { useOpenChanges } from "../../../changes/open-changes.ts";
import type { HoverCards } from "../../issue/hover-card/use-hover-card.ts";
import { Tipped } from "./property-tip.tsx";

type ChangeStripProps = { coordinatorId: CoordinatorId; issue: IssueRow; tips: HoverCards };

export function ChangeStrip({ coordinatorId, issue, tips }: ChangeStripProps) {
  const changes = useIssueChanges(issue);
  const open = useOpenChanges(coordinatorId, issue);
  if (changes === null) return null;
  const { stat } = changes;
  const source = sourceWords(issue, changes);
  return (
    <Tipped tips={tips} tipKey="changes" name="Changes" text={`${filesWord(stat.fileCount)} · +${stat.additions} −${stat.deletions} · ${source}`}>
      <button type="button" className="rmi-strip" onClick={() => open()} aria-label={`${changesWords(stat)}, ${source}`}>
        <Squares stat={stat} />
        <span className="rmi-strip-files">{filesWord(stat.fileCount)}</span>
        <LineCounts lines={stat} />
        <ChevronGlyph />
      </button>
    </Tipped>
  );
}

const SQUARES = 5;

function Squares({ stat }: { stat: DiffStat }) {
  const lines = stat.additions + stat.deletions;
  const added = lines === 0 ? 0 : Math.round((stat.additions / lines) * SQUARES);
  const kindOf = (i: number) => (lines === 0 ? undefined : i < added ? "added" : "removed");
  return (
    <span className="rmi-squares" aria-hidden>
      {Array.from({ length: SQUARES }, (_, i) => (
        <i key={i} data-kind={kindOf(i)} />
      ))}
    </span>
  );
}

function ChevronGlyph() {
  return (
    <svg className="rmi-strip-chevron" width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m9 6 6 6-6 6" />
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
