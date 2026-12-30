import type { IssueFeed, IssueRow } from "../../../../contract.ts";
import { STATUS_LABELS } from "../../../../model/issue/status.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { prName } from "../../../../model/verdict/pr.ts";
import { changesWords, DiffCounts } from "../../../changes/diff-counts.tsx";
import { useIssueChanges, type IssueChanges } from "../../../changes/issue-changes.ts";
import { useOpenChanges } from "../../../changes/open-changes.ts";
import { JiraBadge } from "../../issue/badges/jira-badge.tsx";
import { PrBadge } from "../../issue/badges/pr-badge.tsx";
import { StatusGlyph } from "../../issue/status-glyph.tsx";
import { Assignees } from "./assignees.tsx";

type PropertiesProps = {
  coordinatorId: CoordinatorId;
  issue: IssueRow;
  agents: IssueFeed["agents"] | null;
};

export function Properties({ coordinatorId, issue, agents }: PropertiesProps) {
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
      {!parent && <ChangesRow coordinatorId={coordinatorId} issue={issue} />}
      {!parent && (
        <>
          <dt>Assignee</dt>
          <dd>{agents !== null && <Assignees agents={agents} />}</dd>
        </>
      )}
    </dl>
  );
}

function ChangesRow({ coordinatorId, issue }: { coordinatorId: CoordinatorId; issue: IssueRow }) {
  const changes = useIssueChanges(issue);
  const open = useOpenChanges(coordinatorId, issue);
  if (changes === null) return null;
  const source = sourceWords(issue, changes);
  return (
    <>
      <dt>Changes</dt>
      <dd>
        <button type="button" className="rmi-changes-chip" onClick={() => open()} aria-label={`${changesWords(changes.stat)}, ${source}`}>
          <DiffCounts stat={changes.stat} />
          <span className="rmi-changes-chip-source" aria-hidden>
            {source}
          </span>
        </button>
      </dd>
    </>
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
