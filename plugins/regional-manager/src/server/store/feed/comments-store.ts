import { z } from "zod";
import { commentIdSchema, type CommentId } from "../../../model/feed/comment-id.ts";
import { commentAuthorSchema, commentSchema, type Comment, type CommentAuthor, type SubmissionId } from "../../../model/feed/comment.ts";
import type { InboxEvent } from "../../../model/inbox/inbox-event.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { insertEvent } from "../inbox/inbox-store.ts";
import { json, rowIdOf, type Db } from "../rows.ts";

export type NewComment = Pick<Comment, "issueId" | "author" | "text" | "replyTo"> & { submission: SubmissionId | null };

export function commentsStore(db: Db) {
  return {
    commentIssue(coordinatorId: CoordinatorId, { issueId, author, text, replyTo, submission }: NewComment, at: number): CommentId | null {
      return db().transaction(() => {
        const posted = submission === null ? undefined : db().prepare("SELECT id FROM comments WHERE coordinator_id = ? AND submission = ?").get(coordinatorId, submission);
        if (posted !== undefined) return z.object({ id: idOfRowSchema }).parse(posted).id;
        if (replyTo !== null && db().prepare("SELECT 1 FROM comments WHERE id = ? AND coordinator_id = ? AND issue_id = ?").get(rowIdOf(replyTo), coordinatorId, issueId) === undefined) return null;
        const row = db()
          .prepare("INSERT INTO comments (coordinator_id, issue_id, author, text, reply_to, at, submission) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id")
          .get(coordinatorId, issueId, JSON.stringify(author), text, replyTo === null ? null : rowIdOf(replyTo), at, submission);
        const commentId = z.object({ id: idOfRowSchema }).parse(row).id;
        const event = announcementOf(author, issueId, commentId);
        if (event !== null) insertEvent(db, coordinatorId, event, at);
        return commentId;
      })();
    },

    commentsOf(coordinatorId: CoordinatorId, issueId: IssueId): Comment[] {
      return db().prepare(`SELECT ${COLUMNS} FROM comments WHERE coordinator_id = ? AND issue_id = ? ORDER BY id`).all(coordinatorId, issueId).map(toComment);
    },

    comment(id: CommentId): Comment | null {
      const row = db().prepare(`SELECT ${COLUMNS} FROM comments WHERE id = ?`).get(rowIdOf(id));
      return row === undefined ? null : toComment(row);
    },
  };
}

function announcementOf(author: CommentAuthor, issueId: IssueId, commentId: CommentId): InboxEvent | null {
  switch (author.kind) {
    case "user":
      return { kind: "comment-to-you", issueId, commentId };
    case "agent":
      return { kind: "comment", issueId, agentId: author.agentId, commentId };
    case "manager":
      return null;
    default:
      return author satisfies never;
  }
}

const idOfRowSchema = z.number().int().transform((id) => commentIdSchema.parse(`m${id}`));
const COLUMNS = "id, issue_id AS issueId, at, text, reply_to AS replyTo, author";
const commentRowSchema = commentSchema.extend({ id: idOfRowSchema, replyTo: idOfRowSchema.nullable(), author: json(commentAuthorSchema) });
const toComment = (row: unknown): Comment => commentRowSchema.parse(row);
