// What a piece of news is about, as a small pill on its row: an issue as its live glyph, its id and
// its status in words, read from the board's read that the issue links in chat share, so it changes as
// the board does while the message never renders again; or the manager's short name for it, as written.
import "../board/issue/issue-board.css";
import { STATUS_LABELS } from "../../model/issue/status.ts";
import type { Subject } from "../../model/chat/news/subject.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { IssueGlyph } from "../board/issue/status-glyph.tsx";
import { useBoardIssue } from "../board/use-board-issue.ts";

export function SubjectChip({ coordinatorId, about }: { coordinatorId: CoordinatorId; about: Subject }) {
  return about.kind === "issue" ? <IssueChip coordinatorId={coordinatorId} issueId={about.issueId} /> : <span className="rmi-subject rmi-subject-words">{about.words}</span>;
}

// ------------------------------------------------------------------ layer 2

/**
 * The issue's glyph, id and status as its board reads now: its id alone until the read has it, for
 * an issue its board no longer has, or while the board can't be read, when a status would be one the
 * plugin can't vouch for.
 */
function IssueChip({ coordinatorId, issueId }: { coordinatorId: CoordinatorId; issueId: IssueId }) {
  const { read, issue } = useBoardIssue(coordinatorId, issueId);
  const known = issue !== undefined && read.error === null ? issue : null;
  return (
    <span className="rmi-subject">
      {known !== null && <IssueGlyph issue={known} />}
      <span className="rmi-subject-key">{issueId}</span>
      {known !== null && <span className="rmi-subject-status">· {known.needsYou === null ? STATUS_LABELS[known.status] : "Needs you"}</span>}
    </span>
  );
}
