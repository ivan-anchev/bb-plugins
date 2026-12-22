import type { ReactNode, RefCallback } from "react";
import type { IssueRow as Row } from "../../../../contract.ts";
import { CompletedRow } from "./completed-row.tsx";
import { Rails, type RailShape } from "./rails.tsx";

type SubIssueTreeProps = {
  id: string;
  parent: Row;
  subIssues: readonly Row[];
  completed: { open: boolean; onToggle(): void };
  itemRef(sub: Row): RefCallback<HTMLElement>;
  parentAsks: boolean;
  children(sub: Row): ReactNode;
};

export function SubIssueTree({ id, parent, subIssues, completed, itemRef, parentAsks, children }: SubIssueTreeProps) {
  const lines = linesOf(parent, subIssues, completed.open);
  const reach = ONE_LINE_REACH + (parentAsks ? ASK_LINE : 0);
  return (
    <ul id={id} className="rmi-list rmi-sub-issues">
      {lines.map((line, i) => (
        <li key={line.kind === "sub-issue" ? line.issue.id : COMPLETED_KEY} ref={line.kind === "sub-issue" ? itemRef(line.issue) : undefined}>
          <Rails shape={ROW_RAILS} reach={i === 0 ? reach : 0} last={i === lines.length - 1} />
          {line.kind === "sub-issue" ? children(line.issue) : <CompletedRow count={line.count} open={completed.open} controls={id} onToggle={completed.onToggle} />}
        </li>
      ))}
    </ul>
  );
}

type Line = { kind: "sub-issue"; issue: Row } | { kind: "completed"; count: number };

function linesOf(parent: Row, subIssues: readonly Row[], completedOpen: boolean): Line[] {
  const line = (issue: Row): Line => ({ kind: "sub-issue", issue });
  if (parent.status === "done") return subIssues.map(line);
  const done = subIssues.filter(({ status }) => status === "done");
  const open = subIssues.filter(({ status }) => status !== "done").map(line);
  if (done.length === 0) return open;
  return [...open, { kind: "completed", count: done.length }, ...(completedOpen ? done.map(line) : [])];
}

const COMPLETED_KEY = "+ completed";

const ONE_LINE_REACH = 8;
const ASK_LINE = 18;

const ROW_RAILS: RailShape = { line: 30, trunk: 14.5, tip: 26 };
