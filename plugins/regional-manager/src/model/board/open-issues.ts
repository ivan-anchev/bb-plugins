import { z } from "zod";
import { decisionIdSchema, type Decision } from "../decision.ts";
import { issueIdSchema, type IssueId } from "../issue/issue.ts";
import { issueStatusSchema, type IssueStatus } from "../issue/status.ts";
import { laneOf, waitingDecisions } from "./board-groups.ts";

const UNDER_WAY: readonly IssueStatus[] = ["verifying", "reviewing", "in-progress"];

const listedSchema = z.object({ id: issueIdSchema, title: z.string(), status: issueStatusSchema, parentId: issueIdSchema.nullable() });

export const openIssuesSchema = z.object({
  needsYou: z.array(listedSchema.extend({ reason: z.string() })),
  underWay: z.array(listedSchema),
  parents: z.array(listedSchema.omit({ parentId: true })),
  decisions: z.array(z.object({ id: decisionIdSchema, question: z.string() })),
});
export type OpenIssues = z.infer<typeof openIssuesSchema>;

type Row = { id: IssueId; title: string; status: IssueStatus; parentId: IssueId | null; needsYou: string | null };

export function openIssues(decisions: readonly Decision[], rows: readonly Row[]): OpenIssues {
  const needsYou = rows.flatMap((row) => (row.needsYou === null ? [] : [{ ...listed(row), reason: row.needsYou }]));
  const underWay = UNDER_WAY.flatMap((status) => rows.filter((row) => laneOf(row) === status).map(listed));
  const isListed = new Set([...needsYou, ...underWay].map(({ id }) => id));
  const parentIds = new Set([...needsYou, ...underWay].flatMap(({ parentId }) => (parentId === null || isListed.has(parentId) ? [] : [parentId])));
  return {
    needsYou,
    underWay,
    parents: rows.filter(({ id }) => parentIds.has(id)).map(({ id, title, status }) => ({ id, title, status })),
    decisions: waitingDecisions(decisions, rows).flatMap(({ id, issueId, question }) => (issueId !== null && isListed.has(issueId) ? [] : [{ id, question }])),
  };
}

const listed = ({ id, title, status, parentId }: Row) => ({ id, title, status, parentId });
