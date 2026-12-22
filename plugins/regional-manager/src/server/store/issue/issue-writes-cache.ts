import { z } from "zod";
import type { IssueId } from "../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { Db } from "../rows.ts";

export function issueWritesCache<T>(db: Db) {
  const managers = new Map<CoordinatorId, Map<IssueId, { writes: number; value: T }>>();

  function issuesOf(coordinatorId: CoordinatorId): Map<IssueId, { writes: number; value: T }> {
    const issues = managers.get(coordinatorId) ?? new Map<IssueId, { writes: number; value: T }>();
    managers.set(coordinatorId, issues);
    return issues;
  }

  return {
    read(coordinatorId: CoordinatorId, issueId: IssueId, fresh: () => T): T {
      if (db().inTransaction) return fresh();
      const writes = issueWritesOf(db, coordinatorId, issueId);
      const issues = issuesOf(coordinatorId);
      const kept = issues.get(issueId);
      if (kept?.writes === writes) return kept.value;
      const value = fresh();
      issues.set(issueId, { writes, value });
      return value;
    },

    forget(coordinatorId: CoordinatorId): void {
      managers.delete(coordinatorId);
    },
  };
}

function issueWritesOf(db: Db, coordinatorId: CoordinatorId, issueId: IssueId): number {
  const row = db().prepare("SELECT writes FROM issue_writes WHERE coordinator_id = ? AND issue_id = ?").get(coordinatorId, issueId);
  return row === undefined ? 0 : writesRowSchema.parse(row).writes;
}

const writesRowSchema = z.object({ writes: z.number().int() });
