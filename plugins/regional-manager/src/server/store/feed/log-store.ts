import { z } from "zod";
import { logEventSchema, statusMoves, type LogEvent, type Logged } from "../../../model/feed/log-event.ts";
import { issueIdSchema, type IssueId } from "../../../model/issue/issue.ts";
import { issueStatusSchema, type IssueStatus, type IssueView } from "../../../model/issue/status.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { Db } from "../rows.ts";

export function appendLog(db: Db, coordinatorId: CoordinatorId, issueId: IssueId, at: number, events: readonly LogEvent[]): void {
  const insert = db().prepare("INSERT INTO issue_log (coordinator_id, issue_id, at, event) VALUES (?, ?, ?, ?)");
  for (const event of events) insert.run(coordinatorId, issueId, at, JSON.stringify(event));
}

export function logStore(db: Db) {
  return {
    logOf(coordinatorId: CoordinatorId, issueId: IssueId): Logged[] {
      return db()
        .prepare("SELECT at, event FROM issue_log WHERE coordinator_id = ? AND issue_id = ? ORDER BY seq")
        .all(coordinatorId, issueId)
        .flatMap((row) => {
          const columns = logRowSchema.safeParse(row).data;
          const logged = columns === undefined ? null : eventOf(columns.event);
          return columns === undefined || logged === null ? [] : [{ at: columns.at, event: logged }];
        });
    },

    observeStatuses(coordinatorId: CoordinatorId, views: readonly Pick<IssueView, "issue" | "status">[], at: number): number {
      return db().transaction(() => {
        const moves = statusMoves(lastStatuses(db, coordinatorId), views);
        for (const { issueId, status } of moves) appendLog(db, coordinatorId, issueId, at, [{ kind: "status", status }]);
        return moves.length;
      })();
    },
  };
}

function lastStatuses(db: Db, coordinatorId: CoordinatorId): Map<IssueId, IssueStatus> {
  const rows = db()
    .prepare("SELECT issue_id AS issueId, json_extract(event, '$.status') AS status, max(seq) FROM issue_log WHERE coordinator_id = ? AND json_extract(event, '$.kind') = 'status' GROUP BY issue_id")
    .all(coordinatorId);
  return new Map(rows.flatMap((row) => lastStatusRowSchema.safeParse(row).data ?? []).map(({ issueId, status }) => [issueId, status]));
}

function eventOf(text: string): LogEvent | null {
  try {
    return logEventSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

const logRowSchema = z.object({ at: z.number().int(), event: z.string() });
const lastStatusRowSchema = z.object({ issueId: issueIdSchema, status: issueStatusSchema });
