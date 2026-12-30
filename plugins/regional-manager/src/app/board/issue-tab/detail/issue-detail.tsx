import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { coordinatorContract as contract, type IssueRow } from "../../../../contract.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import { ReadFailure } from "../../../ui/read-failure.tsx";
import { TabMarkdown } from "../../../ui/tab-markdown/tab-markdown.tsx";
import { IssueHeader } from "../issue-header.tsx";
import { DiscloseGlyph } from "./disclose-glyph.tsx";
import { Feed } from "../feed/feed.tsx";
import { IssueRelations } from "./issue-relations.tsx";

type IssueDetailProps = {
  coordinatorId: CoordinatorId;
  issue: IssueRow;
  issues: readonly IssueRow[];
};

export function IssueDetail({ coordinatorId, issue, issues }: IssueDetailProps) {
  const read = experimental_useRpcQuery({ contract, method: "issueFeed", input: { coordinatorId, issueId: issue.id } });
  const feed = read.data;
  return (
    <>
      <IssueHeader coordinatorId={coordinatorId} issue={issue} agents={feed?.agents ?? null} />
      {read.error !== null && <ReadFailure onRetry={() => void read.refetch()}>Could not read {issue.id}: {read.error.message}</ReadFailure>}
      {feed === undefined && read.error === null && <p className="rmi-description">Loading…</p>}
      {feed !== undefined && (
        <>
          <div className="rmi-description">
            <TabMarkdown text={feed.description} />
          </div>
          {feed.brief !== null && <Brief brief={feed.brief} />}
          <IssueRelations issue={issue} dependsOn={feed.dependsOn} blocks={feed.blocks} issues={issues} />
          <Feed coordinatorId={coordinatorId} issue={issue} feed={feed} />
        </>
      )}
    </>
  );
}

function Brief({ brief }: { brief: string }) {
  return (
    <details className="rmi-report-fold rmi-brief">
      <summary>
        <DiscloseGlyph />
        Brief
      </summary>
      <div className="rmi-description">
        <TabMarkdown text={brief} />
      </div>
    </details>
  );
}
