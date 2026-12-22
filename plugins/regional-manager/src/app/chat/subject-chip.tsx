import { experimental_usePluginId, Markdown } from "@get-bb/plugin-sdk/app";
import type { Subject } from "../../model/chat/news/subject.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import { issueLinkMarkdown } from "../../model/issue/link/issue-link.ts";
import { STATUS_LABELS } from "../../model/issue/status.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { useBoardIssue } from "../board/use-board-issue.ts";

export function SubjectChip({ coordinatorId, about }: { coordinatorId: CoordinatorId; about: Subject }) {
  return about.kind === "issue" ? <IssueChip coordinatorId={coordinatorId} issueId={about.issueId} /> : <span className="rmi-subject rmi-subject-words">{about.words}</span>;
}

function IssueChip({ coordinatorId, issueId }: { coordinatorId: CoordinatorId; issueId: IssueId }) {
  const pluginId = experimental_usePluginId();
  const { read, issue } = useBoardIssue(coordinatorId, issueId);
  const known = issue !== undefined && read.error === null ? issue : null;
  return (
    <span className="rmi-subject">
      <span className="rmi-subject-link">
        <Markdown content={issueLinkMarkdown(pluginId, { coordinatorId, issueId })} />
      </span>
      {known !== null && <span className="rmi-subject-status">· {known.needsYou === null ? STATUS_LABELS[known.status] : "Needs you"}</span>}
    </span>
  );
}
