import { z } from "zod";
import type { Execution } from "../agent/execution.ts";
import { ONE_LINE } from "../one-line.ts";
import type { CoordinatorId } from "../role.ts";
import type { JiraTicket } from "./jira/jira-ticket.ts";
import type { IssueKey } from "./key/issue-key.ts";
import { isVerified, minCriteria, PIPELINES, type Kind } from "./kind.ts";

export const issueIdSchema = z.string().regex(/^[A-Z]{1,3}-[1-9][0-9]*$/, "An issue id is the project's key and a number, such as BBP-4").brand<"issueId">();
export type IssueId = z.infer<typeof issueIdSchema>;

export const issueIdOf = (key: IssueKey, number: number): IssueId => issueIdSchema.parse(`${key}-${number}`);

export const MAX_TITLE_CHARS = 80;

export const titleSchema = z.string().trim().min(1).max(MAX_TITLE_CHARS).regex(ONE_LINE, "A title is one line");

export const descriptionSchema = z.string().trim().min(1).max(2_000);

export const briefSchema = z.string().trim().min(1).max(20_000);

export const MAX_CRITERIA = 12;
const MAX_CRITERION_CHARS = 500;

export const doneCriteriaSchema = z.array(z.string().trim().min(1).max(MAX_CRITERION_CHARS)).max(MAX_CRITERIA);
export type DoneCriteria = z.infer<typeof doneCriteriaSchema>;

export const restSchema = z.enum(["backlog", "todo"]);
export type Rest = z.infer<typeof restSchema>;

export const closedAsSchema = z.enum(["canceled", "accepted"]);

export const managerStatusSchema = z.enum(["backlog", "todo", "canceled", "done", "in-review"]);

export type Issue = {
  id: IssueId;
  coordinatorId: CoordinatorId;
  kind: Kind;
  title: string;
  description: string;
  brief: string | null;
  doneCriteria: DoneCriteria;
  verifier: Execution | null;
  reviewer: Execution | null;
  jira: JiraTicket | null;
  rest: Rest;
  parentId: IssueId | null;
  dependsOn: IssueId[];
  closed: null | { as: z.infer<typeof closedAsSchema>; at: number };
  createdAt: number;
};

export type NewIssue = Pick<Issue, "kind" | "title" | "description" | "brief" | "doneCriteria" | "verifier" | "reviewer" | "jira" | "rest" | "parentId" | "dependsOn">;

export function briefToStart(issue: Pick<Issue, "id" | "kind" | "brief" | "doneCriteria">): { brief: string } | { refused: string } {
  if (issue.brief === null) return { refused: `${issue.id} has no brief yet. Write one with issue_update.` };
  const fewest = minCriteria(issue.kind);
  if (issue.doneCriteria.length < fewest) return { refused: `${issue.id} needs done-criteria (at least ${fewest}) before an agent starts. Add doneCriteria with issue_update.` };
  return { brief: issue.brief };
}

export function verifierProblem(kind: Kind, namesVerifier: boolean): string | null {
  if (!namesVerifier || isVerified(kind)) return null;
  const label = PIPELINES[kind].label.toLowerCase();
  return `a ${label} issue has no verifier: nothing verifies it`;
}
