// What a piece of news is about, as a small pill on its row. An issue is the plugin's chat issue link,
// drawn by bb's Markdown as any issue link in a message is, so the chat-links overlay gives it its
// live glyph, its hover card and its press, which opens the issue; then its status in words, read
// from the board's read that the link shares, so both change as the board does while the message
// never renders again. Or the manager's short name for it, as written.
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

// ------------------------------------------------------------------ layer 2

/**
 * The issue's link, then its status as its board reads now: no status until the read has it, for an
 * issue its board no longer has, or while the board can't be read, when it would be one the plugin
 * can't vouch for.
 */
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
