import "./issue-board.css";
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import type { IssueRow as Row } from "../../../contract.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import { boardGroups, LANE_LABELS, waitingDecisions, type BoardItem, type Lane } from "../../../model/board/board-groups.ts";
import type { Decision } from "../../../model/decision.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { useFocusKeptAcrossGroups } from "../../ui/focus-hand-off.ts";
import { LaneHeader } from "../../ui/lane-header/lane-header.tsx";
import { useOpenIssue } from "../issue-tab/open-issue.ts";
import { revealQuestionOf } from "../issue-tab/question-reveal.ts";
import { HoverCard } from "./hover-card/hover-card.tsx";
import { useHoverCards } from "./hover-card/use-hover-card.ts";
import { IssueRow } from "./row/issue-row.tsx";
import type { SubIssueToggle } from "./row/pills.tsx";
import { SubIssueTree } from "./row/sub-issue-tree.tsx";
import { UnfiledQuestionRow } from "./unfiled-question-row.tsx";

type IssueBoardProps = { coordinatorId: CoordinatorId; decisions: readonly Decision[]; issues: readonly Row[]; showEmptyStatuses: boolean };

export function IssueBoard({ coordinatorId, decisions, issues, showEmptyStatuses }: IssueBoardProps) {
  const ids = useId();
  const [folded, toggleLane] = useToggledSet(FOLDED_AT_FIRST);
  const [parentsOpen, toggleParent] = useToggledSet<IssueId>(NONE);
  const [completedShown, toggleCompleted] = useToggledSet<IssueId>(NONE);
  const groups = boardGroups(decisions, issues, { showEmpty: showEmptyStatuses });
  const laneOfKey = (key: string): Lane | null => groups.find(({ rows }) => rows.some((entry) => livesIn(entry).includes(key)))?.lane ?? null;
  const focus = useFocusKeptAcrossGroups(laneOfKey);
  const cards = useHoverCards();
  const open = useOpenIssue();
  const asking = new Set(waitingDecisions(decisions, issues).map(({ issueId }) => issueId));

  const opener = (issue: Row, ask: string | null) => () => {
    if (ask !== null && asking.has(issue.id)) revealQuestionOf(coordinatorId, issue.id);
    open(issue);
  };

  const issueRow = (issue: Row, rowKey: string, { ask = null, under = null, toggle = null }: Partial<RowPlace> = {}) => (
    <IssueRow ref={focus.target(rowKey)} issue={issue} under={under} ask={ask} toggle={toggle} onOpen={opener(issue, ask)} hover={cards.trigger(rowKey)}>
      {cards.shown === rowKey && <HoverCard issue={issue} issues={issues} presence={cards.presence(rowKey)} />}
    </IssueRow>
  );

  function parentRows(issue: Row, subIssues: readonly Row[], ask: string | null): ReactNode {
    const listId = `${ids}-${issue.id}-sub-issues`;
    const toggle: SubIssueToggle | null = subIssues.length === 0 ? null : { open: parentsOpen.has(issue.id), controls: listId, onToggle: () => toggleParent(issue.id) };
    return (
      <>
        {issueRow(issue, issue.id, { ask, toggle })}
        {toggle?.open === true && (
          <SubIssueTree
            id={listId}
            parent={issue}
            subIssues={subIssues}
            completed={{ open: completedShown.has(issue.id), onToggle: () => toggleCompleted(issue.id) }}
            itemRef={(sub) => focus.item(sub.id)}
            parentAsks={ask !== null}
          >
            {(sub) => issueRow(sub, sub.id)}
          </SubIssueTree>
        )}
      </>
    );
  }

  function item(entry: BoardItem<Row>): ReactNode {
    switch (entry.kind) {
      case "unfiled-question":
        return <UnfiledQuestionRow ref={focus.target(rowKeyOf(entry))} coordinatorId={coordinatorId} decision={entry.decision} />;
      case "issue":
        return parentRows(entry.issue, entry.subIssues, entry.lane === "needs-you" ? entry.issue.needsYou : null);
      case "flagged-sub-issue":
        return issueRow(entry.issue, rowKeyOf(entry), { ask: entry.issue.needsYou, under: entry.issue.parentId });
      case "canceled-sub-issue":
        return issueRow(entry.issue, rowKeyOf(entry), { under: entry.issue.parentId });
      default:
        return entry satisfies never;
    }
  }

  return (
    <div className="rmi-board" style={idColumn(issues)} {...cards.board}>
      {groups.map(({ lane, rows }) => {
        const open = !folded.has(lane);
        const headerId = `${ids}-${lane}`;
        return (
          <section key={lane} aria-labelledby={headerId} className="rmi-lane-section">
            <LaneHeader ref={focus.header(lane)} id={headerId} listId={`${headerId}-list`} name={LANE_LABELS[lane]} count={rows.length} open={open} onToggle={() => toggleLane(lane)} />
            {open && (
              <ul id={`${headerId}-list`} className="rmi-list">
                {rows.map((entry) => (
                  <li key={rowKeyOf(entry)} ref={focus.item(idOf(entry))}>
                    {item(entry)}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

const idOf = (entry: BoardItem<Row>): string => (entry.kind === "unfiled-question" ? entry.decision.id : entry.issue.id);

const rowKeyOf = (entry: BoardItem<Row>): string => (entry.kind === "flagged-sub-issue" ? `${entry.issue.id} under Needs you` : idOf(entry));

function livesIn(entry: BoardItem<Row>): string[] {
  switch (entry.kind) {
    case "unfiled-question":
      return [entry.decision.id];
    case "issue":
      return [entry.issue.id, ...entry.subIssues.map(({ id }) => id)];
    case "canceled-sub-issue":
      return [entry.issue.id];
    case "flagged-sub-issue":
      return [];
    default:
      return entry satisfies never;
  }
}

type RowPlace = { ask: string | null; under: IssueId | null; toggle: SubIssueToggle | null };

const FOLDED_AT_FIRST: ReadonlySet<Lane> = new Set(["backlog", "done", "canceled"]);

const NONE: ReadonlySet<IssueId> = new Set();

function useToggledSet<Key>(initial: ReadonlySet<Key>): [ReadonlySet<Key>, (key: Key) => void] {
  const [keys, setKeys] = useState(initial);
  return [keys, (key) => setKeys((current) => toggled(current, key))];
}

function toggled<Key>(keys: ReadonlySet<Key>, key: Key): ReadonlySet<Key> {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

const idColumn = (issues: readonly Row[]): CSSProperties & Record<"--rmi-id-ch", number> => ({ "--rmi-id-ch": Math.max(0, ...issues.map(({ id }) => id.length)) });
