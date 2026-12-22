import type { IssueFeed, IssueRow } from "../../../../contract.ts";
import { STATUS_LABELS } from "../../../../model/issue/status.ts";
import { JiraBadge } from "../../issue/badges/jira-badge.tsx";
import { PrBadge } from "../../issue/badges/pr-badge.tsx";
import { StatusGlyph } from "../../issue/status-glyph.tsx";
import { Assignees } from "./assignees.tsx";

type PropertiesProps = {
  issue: IssueRow;
  agents: IssueFeed["agents"] | null;
};

export function Properties({ issue, agents }: PropertiesProps) {
  const parent = issue.subIssues !== null;
  return (
    <dl className="rmi-properties">
      <dt>Status</dt>
      <dd>
        <StatusGlyph status={issue.status} />
        <span className="rmi-properties-status" aria-hidden>
          {STATUS_LABELS[issue.status]}
        </span>
      </dd>
      {issue.pr !== null && (
        <>
          <dt>Pull request</dt>
          <dd>
            <PrBadge pr={issue.pr} />
          </dd>
        </>
      )}
      {issue.jira !== null && (
        <>
          <dt>Jira</dt>
          <dd>
            <JiraBadge ticket={issue.jira} />
          </dd>
        </>
      )}
      {!parent && (
        <>
          <dt>Assignee</dt>
          <dd>{agents !== null && <Assignees agents={agents} />}</dd>
        </>
      )}
    </dl>
  );
}
