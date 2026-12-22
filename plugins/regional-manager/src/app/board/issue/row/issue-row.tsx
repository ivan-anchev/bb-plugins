import "./row-box.css";
import "./issue-row.css";
import type { HTMLAttributes, ReactNode, Ref } from "react";
import type { IssueRow as Row } from "../../../../contract.ts";
import type { IssueId } from "../../../../model/issue/issue.ts";
import { STATUS_LABELS, type IssueStatus } from "../../../../model/issue/status.ts";
import { JiraBadge } from "../badges/jira-badge.tsx";
import { PrBadge } from "../badges/pr-badge.tsx";
import { IssueGlyph } from "../status-glyph.tsx";
import { FadingText } from "./fading-text.tsx";
import { IssuePills, type SubIssueToggle } from "./pills.tsx";

type IssueRowProps = {
  ref: Ref<HTMLButtonElement>;
  issue: Row;
  under: IssueId | null;
  ask: string | null;
  toggle: SubIssueToggle | null;
  onOpen(): void;
  hover: HTMLAttributes<HTMLDivElement>;
  children?: ReactNode;
};

export function IssueRow({ ref, issue, under, ask, toggle, onOpen, hover, children }: IssueRowProps) {
  return (
    <div className="rmi-rowbox" data-asks={ask !== null || undefined} {...hover}>
      <button
        ref={ref}
        type="button"
        className="rmi-row"
        data-strong={issue.needsYou !== null || undefined}
        data-quiet={QUIET.has(issue.status) || undefined}
        aria-label={spoken(issue)}
        onClick={onOpen}
      >
        <span className="rmi-slot"><IssueGlyph issue={issue} /></span>
        <span className="rmi-row-id">
          {under !== null && (
            <>
              {under}
              <span className="rmi-crumb">›</span>
            </>
          )}
          {issue.id}
        </span>
        <FadingText text={issue.title} />
        {ask !== null && (
          <span className="rmi-ask">
            <FadingText text={ask} />
          </span>
        )}
      </button>
      <span className="rmi-meta">
        <IssuePills issue={issue} length="short" toggle={toggle} />
        {issue.jira !== null && <JiraBadge ticket={issue.jira} />}
        {issue.pr !== null && <PrBadge pr={issue.pr} />}
      </span>
      {children}
    </div>
  );
}

const QUIET: ReadonlySet<IssueStatus> = new Set(["done", "canceled"]);

const spoken = (issue: Row): string =>
  [
    `${issue.id}: ${issue.title}`,
    ...(issue.parentId === null ? [] : [`sub-issue of ${issue.parentId}`]),
    STATUS_LABELS[issue.status],
    ...(issue.needsYou === null ? [] : [`needs you: ${issue.needsYou}`]),
    ...(issue.subIssues === null || issue.subIssues.total === 0 ? [] : [`${issue.subIssues.done} of ${issue.subIssues.total} sub-issues done`]),
    ...listed("blocked by", issue.blockedBy),
    ...listed("blocks", issue.blocks),
    ...(issue.headline === null || issue.headline === issue.needsYou ? [] : [issue.headline]),
  ].join(", ");

const listed = (lead: string, ids: readonly IssueId[]): string[] => (ids.length === 0 ? [] : [`${lead} ${new Intl.ListFormat("en", { type: "conjunction" }).format(ids)}`]);
