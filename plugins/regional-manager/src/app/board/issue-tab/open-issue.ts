import { experimental_useAppPanel, type ExperimentalOpenTabOptions } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import type { IssueRow } from "../../../contract.ts";
import { issueIdSchema, type IssueId } from "../../../model/issue/issue.ts";

export const ISSUE_TAB = { id: "issue", context: { kind: "thread" }, availability: "action" } as const;

export const issueTabParamsSchema = z.object({ issueId: issueIdSchema });
type IssueTabParams = z.infer<typeof issueTabParamsSchema>;

export function useOpenIssue(): (issue: IssueRow) => void {
  const panel = experimental_useAppPanel();
  return (issue) => panel.openTab(issueTabOf(issue.id, issue.title));
}

export function issueTabOf(issueId: IssueId, title: string | null): ExperimentalOpenTabOptions {
  const params: IssueTabParams = { issueId };
  return { tab: ISSUE_TAB, params, title: title === null ? issueId : `${issueId} ${title}` };
}
