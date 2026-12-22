import { z } from "zod";
import { decisionIdSchema, type Decision, type DecisionId, type NewDecision, type Outcome } from "../../../model/decision.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import type { Db } from "../rows.ts";

export function insertDecision(db: Db, coordinatorId: CoordinatorId, { question, context, details, options, recommended, issueId, cap, askedBy }: NewDecision, at: number): Decision {
  const row = db()
    .prepare<unknown[], DecisionRow>(
      `INSERT INTO decisions (coordinator_id, issue_id, question, context, details, options, recommended, asked_at, cap, asked_by, chat_pointer)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? IS NOT NULL AND EXISTS (SELECT 1 FROM coordinators c JOIN roles ch ON ch.ticket = c.chat_ticket WHERE c.id = ? AND ch.thread_id IS NOT NULL))
         RETURNING ${DECISION_COLUMNS}`,
    )
    .get(coordinatorId, issueId, question, context, details, JSON.stringify(options), recommended, at, cap, askedBy, issueId, coordinatorId);
  if (row === undefined) throw new Error("Storing a decision returned no row");
  return toDecision(row);
}

export function owedPointersOf(db: Db, coordinatorId: CoordinatorId): (Decision & { issueId: IssueId })[] {
  return db()
    .prepare<unknown[], DecisionRow>(
`SELECT ${DECISION_COLUMNS} FROM decisions d WHERE coordinator_id = ? AND ${OWES_POINTER} ORDER BY rowid`
    )
    .all(coordinatorId)
    .map(toDecision)
    .filter(onIssue);
}

export function dropPointersOf(db: Db, coordinatorId: CoordinatorId, ids: readonly DecisionId[]): void {
  if (ids.length === 0) return;
  db()
    .prepare(`UPDATE decisions SET chat_pointer = 0 WHERE coordinator_id = ? AND id IN (${ids.map(() => "?").join(", ")})`)
    .run(coordinatorId, ...ids.map(decisionRowId));
}

export function managersOwingPointers(db: Db): CoordinatorId[] {
  return db()
    .prepare(`SELECT DISTINCT coordinator_id AS id FROM decisions d WHERE ${OWES_POINTER}`)
    .all()
    .map((row) => z.object({ id: coordinatorIdSchema }).parse(row).id);
}

export function decisionsOf(db: Db, coordinatorId: CoordinatorId): Decision[] {
  return db().prepare<unknown[], DecisionRow>(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE coordinator_id = ? ORDER BY rowid`).all(coordinatorId).map(toDecision);
}

export function decisionsOfIssue(db: Db, coordinatorId: CoordinatorId, issueId: IssueId): Decision[] {
  return db().prepare<unknown[], DecisionRow>(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE coordinator_id = ? AND issue_id = ? ORDER BY rowid`).all(coordinatorId, issueId).map(toDecision);
}

export function decisionOf(db: Db, id: DecisionId): Decision | null {
  const row = db().prepare<unknown[], DecisionRow>(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE id = ?`).get(decisionRowId(id));
  return row === undefined ? null : toDecision(row);
}

export function settle(db: Db, coordinatorId: CoordinatorId, id: DecisionId, outcome: Outcome): boolean {
  return db().prepare("UPDATE decisions SET outcome = ? WHERE id = ? AND coordinator_id = ? AND outcome IS NULL").run(JSON.stringify(outcome), decisionRowId(id), coordinatorId).changes > 0;
}

export function withdrawOpenOf(db: Db, coordinatorId: CoordinatorId, issueId: IssueId, reason: string, at: number): void {
  const outcome: Outcome = { kind: "withdrawn", reason, at };
  db().prepare("UPDATE decisions SET outcome = ? WHERE coordinator_id = ? AND issue_id = ? AND cap IS NULL AND outcome IS NULL").run(JSON.stringify(outcome), coordinatorId, issueId);
}

const OWES_POINTER = `d.chat_pointer = 1 AND d.outcome IS NULL AND NOT EXISTS (SELECT 1 FROM chat_notes n WHERE n.decision_id = d.id)
  AND EXISTS (SELECT 1 FROM coordinators c JOIN roles ch ON ch.ticket = c.chat_ticket WHERE c.id = d.coordinator_id AND ch.thread_id IS NOT NULL)`;
export const decisionRowId = (id: DecisionId): number => Number(id.slice(1));
export const decisionRowIdSchema = z.number().int().transform((id) => decisionIdSchema.parse(`d${id}`));
const DECISION_COLUMNS = "'d' || id AS id, issue_id AS issueId, question, context, details, options, recommended, asked_at AS askedAt, outcome, cap, asked_by AS askedBy";
type DecisionRow = Omit<Decision, "options" | "outcome"> & { options: string; outcome: string | null };
const toDecision = ({ options, outcome, ...stored }: DecisionRow): Decision => ({ ...stored, options: JSON.parse(options), outcome: outcome === null ? null : JSON.parse(outcome) });
const onIssue = (decision: Decision): decision is Decision & { issueId: IssueId } => decision.issueId !== null;
