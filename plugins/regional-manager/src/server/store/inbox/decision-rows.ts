// The decisions table: the questions put to the user, and how each was settled (decision.ts
// Outcome). Rows are parsed into Decision here and nowhere else. why apart from the inbox's store:
// the issues' store withdraws an issue's open questions as it cancels it, and the inbox's store
// imports the issues' store.
import { z } from "zod";
import { contextSchema, decisionIdSchema, optionSchema, outcomeSchema, type Decision, type DecisionId, type NewDecision, type Outcome } from "../../../model/decision.ts";
import { issueIdSchema, type IssueId } from "../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { json, nullableJson, type Db } from "../rows.ts";

/** Puts a decision to the user, flagging `issueId` Needs you until settled, and returns it with its id; `cap` and `recommended` as decision.ts says. Call inside the transaction that decides to ask. */
export function insertDecision(db: Db, coordinatorId: CoordinatorId, { question, context, details, options, recommended, issueId, cap }: NewDecision, at: number): Decision {
  const row = db()
    .prepare(`INSERT INTO decisions (coordinator_id, issue_id, question, context, details, options, recommended, asked_at, cap) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${DECISION_COLUMNS}`)
    .get(coordinatorId, issueId, question, context, details, JSON.stringify(options), recommended, at, cap);
  return toDecision(row);
}

/** Every decision put to the user for the regional manager, in the order asked. */
export function decisionsOf(db: Db, coordinatorId: CoordinatorId): Decision[] {
  return db().prepare(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE coordinator_id = ? ORDER BY id`).all(coordinatorId).map(toDecision);
}

/** A decision by its id, settled or not; null when there is none. */
export function decisionOf(db: Db, id: DecisionId): Decision | null {
  const row = db().prepare(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE id = ?`).get(rowIdOf(id));
  return row === undefined ? null : toDecision(row);
}

/** Settles the regional manager's decision `id` as `outcome` while it is open; whether it did. Call inside the transaction that records what follows. */
export function settle(db: Db, coordinatorId: CoordinatorId, id: DecisionId, outcome: Outcome): boolean {
  return db().prepare("UPDATE decisions SET outcome = ? WHERE id = ? AND coordinator_id = ? AND outcome IS NULL").run(JSON.stringify(outcome), rowIdOf(id), coordinatorId).changes > 0;
}

/**
 * Withdraws every question of the regional manager's own still open on the issue, with `reason`.
 * why not the plugin's at its cap: the user decides it, and an issue's close lapses it (rounds/cap.ts
 * stillWaits). Call inside the transaction that makes the question moot.
 */
export function withdrawOpenOf(db: Db, coordinatorId: CoordinatorId, issueId: IssueId, reason: string, at: number): void {
  const outcome: Outcome = { kind: "withdrawn", reason, at };
  db().prepare("UPDATE decisions SET outcome = ? WHERE coordinator_id = ? AND issue_id = ? AND cap IS NULL AND outcome IS NULL").run(JSON.stringify(outcome), coordinatorId, issueId);
}

/** A decision's row id is its number: `d7` is row 7. */
const rowIdOf = (id: DecisionId): number => Number(id.slice(1));
const DECISION_COLUMNS = "id, issue_id AS issueId, question, context, details, options, recommended, asked_at AS askedAt, outcome, cap";
const decisionRowSchema = z.object({
  id: z.number().int().transform((id) => decisionIdSchema.parse(`d${id}`)),
  issueId: issueIdSchema.nullable(),
  question: z.string(),
  context: contextSchema.nullable(),
  details: z.string().nullable(),
  options: json(z.array(optionSchema)),
  recommended: z.string().nullable(),
  askedAt: z.number(),
  outcome: nullableJson(outcomeSchema),
  cap: z.number().int().min(1).nullable(),
});
const toDecision = (row: unknown): Decision => decisionRowSchema.parse(row);
