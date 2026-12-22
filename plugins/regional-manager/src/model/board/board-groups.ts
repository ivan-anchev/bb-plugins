import { z } from "zod";
import { isOpen, type Decision } from "../decision.ts";
import type { IssueId } from "../issue/issue.ts";
import { isClosed } from "../issue/relations.ts";
import { STATUS_LABELS, type IssueStatus } from "../issue/status.ts";
import { stillWaits } from "../verdict/rounds/cap.ts";

const laneSchema = z.enum(["needs-you", "in-review", "verifying", "reviewing", "in-progress", "todo", "backlog", "done", "canceled"]);
export type Lane = z.infer<typeof laneSchema>;

export const LANE_LABELS: Record<Lane, string> = { "needs-you": "Needs you", ...STATUS_LABELS };

type Placed = { status: IssueStatus; needsYou: string | null };

type Nested = Placed & { id: IssueId; parentId: IssueId | null };

export const laneOf = ({ status, needsYou }: Placed): Lane => (needsYou === null ? status : "needs-you");

export type BoardDecision = Omit<Decision, "askedBy">;

export function waitingDecisions<Asked extends BoardDecision>(decisions: readonly Asked[], issues: readonly Pick<Nested, "id" | "status">[]): (Asked & { outcome: null })[] {
  const closed = new Set(issues.flatMap(({ id, status }) => (isClosed(status) ? [id] : [])));
  return decisions.filter(isOpen).filter((decision) => stillWaits(decision, decision.issueId !== null && closed.has(decision.issueId)));
}

function byLane<Row extends { lane: Lane }>(rows: readonly Row[], showEmpty: boolean): { lane: Lane; rows: Row[] }[] {
  return laneSchema.options.flatMap((lane) => {
    const inLane = rows.filter((row) => row.lane === lane);
    return inLane.length === 0 && !showEmpty ? [] : [{ lane, rows: inLane }];
  });
}

export type UnfiledQuestion = BoardDecision & { outcome: null; issueId: null };
const isUnfiled = (decision: BoardDecision & { outcome: null }): decision is UnfiledQuestion => decision.issueId === null;

export type BoardItem<Issue> =
  | { kind: "unfiled-question"; lane: "needs-you"; decision: UnfiledQuestion }
  | { kind: "issue"; lane: Lane; issue: Issue; subIssues: Issue[] }
  | { kind: "flagged-sub-issue"; lane: "needs-you"; issue: Issue }
  | { kind: "canceled-sub-issue"; lane: "canceled"; issue: Issue };

export function boardGroups<Issue extends Nested>(decisions: readonly BoardDecision[], issues: readonly Issue[], { showEmpty }: { showEmpty: boolean }): { lane: Lane; rows: BoardItem<Issue>[] }[] {
  const subIssuesOf = (id: IssueId): Issue[] => issues.filter(({ parentId, status }) => parentId === id && status !== "canceled");
  return byLane<BoardItem<Issue>>([
    ...waitingDecisions(decisions, issues).filter(isUnfiled).map((decision) => ({ kind: "unfiled-question", lane: "needs-you", decision }) as const),
    ...issues.flatMap((issue): BoardItem<Issue>[] => {
      if (issue.parentId === null) return [{ kind: "issue", lane: laneOf(issue), issue, subIssues: subIssuesOf(issue.id) }];
      return [
        ...(issue.status === "canceled" ? [{ kind: "canceled-sub-issue", lane: "canceled", issue } as const] : []),
        ...(issue.needsYou === null ? [] : [{ kind: "flagged-sub-issue", lane: "needs-you", issue } as const]),
      ];
    }),
  ], showEmpty);
}

export const needsYouSchema = z.number().int().nonnegative();

export const needsYou = (issues: readonly Placed[]): number => issues.filter((issue) => laneOf(issue) === "needs-you").length;
