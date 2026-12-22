import { z } from "zod";
import type { AgentId } from "../../../model/agent/agent.ts";
import { handoffIdSchema, type HandoffId } from "../../../model/agent/handoff.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { meaningfulChanges, prBadgeSchema, prSnapshotSchema, prUnavailableSchema, type PrSnapshot, type PrStatus, type PrUnavailable } from "../../../model/verdict/pr.ts";
import { insertEvent } from "../inbox/inbox-store.ts";
import { json, nullableJson, type Db } from "../rows.ts";

type PolledPr = PrStatus & { polledAt: number };

const shownOnBoard = (status: PolledPr | null): string => {
  const snapshot = status?.snapshot ?? null;
  return JSON.stringify({ pr: snapshot === null ? null : prBadgeSchema.parse(snapshot), unavailable: status?.unavailable ?? null });
};

export function prStore(db: Db) {
  function prOfBranch(coordinatorId: CoordinatorId, branch: string): PolledPr | null {
    const row = db()
      .prepare(
        `SELECT snapshot, head_seen_at AS headSeenAt, read_at AS readAt, handoff_at_read AS handoffAtRead, unavailable, polled_at AS polledAt
           FROM pr_snapshots WHERE coordinator_id = ? AND branch = ?`,
      )
      .get(coordinatorId, branch);
    return row === undefined ? null : prStatusRowSchema.parse(row);
  }

  function markPolled(coordinatorId: CoordinatorId, branch: string, unavailable: PrUnavailable | null, at: number): void {
    db()
      .prepare(
        `INSERT INTO pr_snapshots (coordinator_id, branch, unavailable, polled_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (coordinator_id, branch) DO UPDATE SET unavailable = excluded.unavailable, polled_at = excluded.polled_at`,
      )
      .run(coordinatorId, branch, unavailable === null ? null : JSON.stringify(unavailable), at);
  }

  function changesShown(coordinatorId: CoordinatorId, branch: string, write: (before: PolledPr | null) => { fed: boolean }): boolean {
    return db().transaction(() => {
      const before = prOfBranch(coordinatorId, branch);
      const { fed } = write(before);
      return fed || shownOnBoard(prOfBranch(coordinatorId, branch)) !== shownOnBoard(before);
    })();
  }

  return {
    prOfBranch,

    savePrRead(coordinatorId: CoordinatorId, branch: string, on: { issueId: IssueId; agentId: AgentId }, pr: PrSnapshot | null, handoffAtRead: HandoffId | null, at: number): boolean {
      return changesShown(coordinatorId, branch, (before) => {
        markPolled(coordinatorId, branch, null, at);
        if (pr === null) return { fed: false };
        const headSeenAt = before !== null && before.snapshot !== null && before.snapshot.headSha === pr.headSha ? before.headSeenAt : at;
        db()
          .prepare("UPDATE pr_snapshots SET snapshot = ?, head_seen_at = ?, read_at = ?, handoff_at_read = ? WHERE coordinator_id = ? AND branch = ?")
          .run(JSON.stringify(pr), headSeenAt, at, handoffAtRead, coordinatorId, branch);
        const changes = meaningfulChanges(before?.snapshot ?? null, pr);
        if (changes.length > 0) insertEvent(db, coordinatorId, { kind: "pr", ...on, pr, changes }, at);
        return { fed: changes.length > 0 };
      });
    },

    markPrUnavailable(coordinatorId: CoordinatorId, branch: string, unavailable: PrUnavailable, at: number): boolean {
      return changesShown(coordinatorId, branch, () => {
        markPolled(coordinatorId, branch, unavailable, at);
        return { fed: false };
      });
    },
  };
}

const polledSchema = z.object({ unavailable: nullableJson(prUnavailableSchema), polledAt: z.number() });
const prStatusRowSchema = z.union([
  polledSchema.extend({ snapshot: z.null() }),
  polledSchema.extend({ snapshot: json(prSnapshotSchema), headSeenAt: z.number(), readAt: z.number(), handoffAtRead: handoffIdSchema.nullable() }),
]);
