import type { IssueFeed, IssueRow } from "../../../../contract.ts";
import { STATUS_LABELS, type IssueStatus } from "../../../../model/issue/status.ts";
import type { PrSnapshot } from "../../../../model/verdict/pr.ts";
import { JiraBadge } from "../../issue/badges/jira-badge.tsx";
import { PrBadge, prBadgeWords } from "../../issue/badges/pr-badge.tsx";
import type { HoverCards } from "../../issue/hover-card/use-hover-card.ts";
import { StatusGlyph } from "../../issue/status-glyph.tsx";
import { Assignees } from "./assignees.tsx";
import { ChangesBadge } from "./changes-badge.tsx";
import { Tipped } from "./property-tip.tsx";

type PropertiesProps = {
  issue: IssueRow;
  agents: IssueFeed["agents"] | null;
  tips: HoverCards;
};

export function Properties({ issue, agents, tips }: PropertiesProps) {
  const { pr, jira } = issue;
  const own = issue.subIssues === null;
  return (
    <div className="rmi-badges" role="group" aria-label="Properties">
      <Tipped tips={tips} tipKey="status" name="Status" text={STATUS_LABELS[issue.status]}>
        <StatusChip status={issue.status} />
      </Tipped>
      {pr !== null && <PrProperty pr={pr} tips={tips} />}
      {own && <ChangesBadge issue={issue} tips={tips} />}
      {jira !== null && (
        <Tipped tips={tips} tipKey="jira" name="Jira" text={`${jira.key} · opens in a new tab`}>
          <JiraBadge ticket={jira} titled={false} />
        </Tipped>
      )}
      {own && agents !== null && <Assignees agents={agents} tips={tips} />}
    </div>
  );
}

function PrProperty({ pr, tips }: { pr: PrSnapshot; tips: HoverCards }) {
  const { name, facts } = prBadgeWords(pr);
  return (
    <Tipped tips={tips} tipKey="pr" name={name} text={facts.join(" · ")}>
      <PrBadge pr={pr} titled={false} />
    </Tipped>
  );
}

function StatusChip({ status }: { status: IssueStatus }) {
  const label = STATUS_LABELS[status];
  return (
    <span className="rmi-status" role="img" aria-label={`Status: ${label}`} tabIndex={0}>
      <StatusGlyph status={status} />
      <span className="rmi-status-label">{label}</span>
    </span>
  );
}
