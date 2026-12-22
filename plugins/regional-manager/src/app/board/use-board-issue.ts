import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { coordinatorContract as contract } from "../../contract.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";

export function useBoardIssue(coordinatorId: CoordinatorId, issueId: IssueId) {
  const read = experimental_useRpcQuery({ contract, method: "board", input: { coordinatorId } });
  const issues = read.data?.issues;
  return { read, issues, issue: issues?.find(({ id }) => id === issueId) };
}
