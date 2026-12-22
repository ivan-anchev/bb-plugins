import type { ReactNode } from "react";
import type { IssueRow } from "../../../contract.ts";
import { STATUS_LABELS, type IssueStatus } from "../../../model/issue/status.ts";

export function IssueGlyph({ issue }: { issue: Pick<IssueRow, "status" | "needsYou"> }) {
  return issue.needsYou === null ? <StatusGlyph status={issue.status} /> : <NeedsYouGlyph />;
}

export function StatusGlyph({ status }: { status: IssueStatus }) {
  return (
    <span className="rmi-state" data-state={status} role="img" aria-label={STATUS_LABELS[status]}>
      {glyph(status)}
    </span>
  );
}

function NeedsYouGlyph() {
  return (
    <span className="rmi-state" data-state="needs-you" role="img" aria-label="Needs you">
      <Icon>
        <circle cx="12" cy="12" r="10" />
        <path d="M12 8v4M12 16h.01" />
      </Icon>
    </span>
  );
}

function glyph(status: IssueStatus): ReactNode {
  switch (status) {
    case "backlog":
      return (
        <Icon>
          <circle cx="12" cy="12" r="9" strokeWidth={2.25} strokeDasharray="0.01 4.71" />
        </Icon>
      );
    case "todo":
      return <Stage fill={null} />;
    case "in-progress":
      return <Stage fill={QUARTER} />;
    case "reviewing":
      return <Stage fill={THREE_EIGHTHS} />;
    case "verifying":
      return <Stage fill={HALF} />;
    case "in-review":
      return <Stage fill={THREE_QUARTERS} />;
    case "done":
      return (
        <Icon>
          <circle cx="12" cy="12" r="10" />
          <path d="m9 12 2 2 4-4" />
        </Icon>
      );
    case "canceled":
      return (
        <Icon>
          <circle cx="12" cy="12" r="10" />
          <path d="m15 9-6 6M9 9l6 6" />
        </Icon>
      );
    default:
      return status satisfies never;
  }
}

function Stage({ fill }: { fill: string | null }) {
  return (
    <Icon>
      <circle cx="12" cy="12" r="10" />
      {fill !== null && <path d={fill} fill="currentColor" stroke="none" />}
    </Icon>
  );
}

const QUARTER = "M12 12V6a6 6 0 0 1 6 6z";
const THREE_EIGHTHS = "M12 12V6a6 6 0 0 1 4.243 10.243z";
const HALF = "M12 6a6 6 0 0 1 0 12z";
const THREE_QUARTERS = "M12 12V6a6 6 0 1 1-6 6z";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}
