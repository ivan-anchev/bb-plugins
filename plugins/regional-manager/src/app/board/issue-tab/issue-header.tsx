import type { IssueFeed, IssueRow } from "../../../contract.ts";
import { PIPELINES } from "../../../model/issue/kind.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { Properties } from "./detail/properties.tsx";

type IssueHeaderProps = {
  coordinatorId: CoordinatorId;
  issue: IssueRow;
  agents: IssueFeed["agents"] | null;
};

export function IssueHeader({ coordinatorId, issue, agents }: IssueHeaderProps) {
  return (
    <header className="rmi-issue-head">
      <div className="rmi-issue-meta">
        <span className="rmi-id">{issue.id}</span>
        <span className="rmi-kind">{PIPELINES[issue.kind].label}</span>
      </div>
      <h2 className="rmi-issue-title">{issue.title}</h2>
      {issue.headline !== null && (
        <p className="rmi-issue-headline" data-strong={issue.needsYou !== null || undefined}>
          {issue.headline}
        </p>
      )}
      <Properties coordinatorId={coordinatorId} issue={issue} agents={agents} />
    </header>
  );
}
