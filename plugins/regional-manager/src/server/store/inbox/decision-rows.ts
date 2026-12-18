// The decisions table: the questions put to the user, and how each was settled (decision.ts
// Outcome). Rows are parsed into Decision here and nowhere else. why apart from the inbox's store:
// the issues' store withdraws an issue's open questions as it cancels it, and the inbox's store
// imports the issues' store.
import { z } from "zod";
import { contextSchema, decisionIdSchema, optionSchema, outcomeSchema, type Decision, type DecisionId, type NewDecision, type Outcome } from "../../../model/decision.ts";
import { issueIdSchema, type IssueId } from "../../../model/issue/issue.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { json, nullableJson, type Db } from "../rows.ts";

/**
 * Puts a decision to the user, flagging `issueId` Needs you until settled, and returns it with its
 * id; `cap` and `recommended` as decision.ts says. One on an issue, asked while the manager's chat is
 * bound, gets a line there pointing to it (owedPointersOf). Call inside the transaction that decides to ask.
 */
export function insertDecision(db: Db, coordinatorId: CoordinatorId, { question, context, details, options, recommended, issueId, cap }: NewDecision, at: number): Decision {
  const row = db()
    .prepare(
      `INSERT INTO decisions (coordinator_id, issue_id, question, context, details, options, recommended, asked_at, cap, chat_pointer)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ? IS NOT NULL AND EXISTS (SELECT 1 FROM coordinators c JOIN roles ch ON ch.ticket = c.chat_ticket WHERE c.id = ? AND ch.thread_id IS NOT NULL))
         RETURNING ${DECISION_COLUMNS}`,
    )
    .get(coordinatorId, issueId, question, context, details, JSON.stringify(options), recommended, at, cap, issueId, coordinatorId);
  return toDecision(row);
}

/**
 * The questions on the manager's issues its chat still owes a line pointing to, in the order asked:
 * asked while the chat was bound, still open, and pointed to by no note yet.
 */
export function owedPointersOf(db: Db, coordinatorId: CoordinatorId): (Decision & { issueId: IssueId })[] {
  return db()
    .prepare(
`SELECT ${DECISION_COLUMNS} FROM decisions d WHERE coordinator_id = ? AND ${OWES_POINTER} ORDER BY id`
    )
    .all(coordinatorId)
    .map(toDecision)
    .filter(onIssue);
}

/**
 * Takes back the pointer the manager's chat owed each of `ids`: questions at an issue's cap that
 * lapsed as their issue closed before it went out (rounds/cap.ts stillWaits), which get none, as an
 * answered or withdrawn one gets none.
 */
export function dropPointersOf(db: Db, coordinatorId: CoordinatorId, ids: readonly DecisionId[]): void {
  if (ids.length === 0) return;
  db()
    .prepare(`UPDATE decisions SET chat_pointer = 0 WHERE coordinator_id = ? AND id IN (${ids.map(() => "?").join(", ")})`)
    .run(coordinatorId, ...ids.map(decisionRowId));
}

/** The managers whose chat owes a line pointing to a question (owedPointersOf). */
export function managersOwingPointers(db: Db): CoordinatorId[] {
  return db()
    .prepare(`SELECT DISTINCT coordinator_id AS id FROM decisions d WHERE ${OWES_POINTER}`)
    .all()
    .map((row) => z.object({ id: coordinatorIdSchema }).parse(row).id);
}

/** Every decision put to the user for the regional manager, in the order asked. */
export function decisionsOf(db: Db, coordinatorId: CoordinatorId): Decision[] {
  return db().prepare(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE coordinator_id = ? ORDER BY id`).all(coordinatorId).map(toDecision);
}

/** A decision by its id, settled or not; null when there is none. */
export function decisionOf(db: Db, id: DecisionId): Decision | null {
  const row = db().prepare(`SELECT ${DECISION_COLUMNS} FROM decisions WHERE id = ?`).get(decisionRowId(id));
  return row === undefined ? null : toDecision(row);
}

/** Settles the regional manager's decision `id` as `outcome` while it is open; whether it did. Call inside the transaction that records what follows. */
export function settle(db: Db, coordinatorId: CoordinatorId, id: DecisionId, outcome: Outcome): boolean {
  return db().prepare("UPDATE decisions SET outcome = ? WHERE id = ? AND coordinator_id = ? AND outcome IS NULL").run(JSON.stringify(outcome), decisionRowId(id), coordinatorId).changes > 0;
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

/**
 * Whether the decision `d` owes its manager's chat a pointer: it was marked for one as asked, is
 * open, no note points to it yet, and the manager's chat is bound. why the chat: a question whose
 * chat went off is pointed to by none, and one asked meanwhile is pointed to in the next chat.
 */
const OWES_POINTER = `d.chat_pointer = 1 AND d.outcome IS NULL AND NOT EXISTS (SELECT 1 FROM chat_notes n WHERE n.decision_id = d.id)
  AND EXISTS (SELECT 1 FROM coordinators c JOIN roles ch ON ch.ticket = c.chat_ticket WHERE c.id = d.coordinator_id AND ch.thread_id IS NOT NULL)`;
/** A decision's row id is its number: `d7` is row 7. */
export const decisionRowId = (id: DecisionId): number => Number(id.slice(1));
/** A decision's id read from its row id. */
export const decisionRowIdSchema = z.number().int().transform((id) => decisionIdSchema.parse(`d${id}`));
const DECISION_COLUMNS = "id, issue_id AS issueId, question, context, details, options, recommended, asked_at AS askedAt, outcome, cap";
const decisionRowSchema = z.object({
  id: decisionRowIdSchema,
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
/** Whether the decision is on an issue: only one on an issue owes its chat a pointer. */
const onIssue = (decision: Decision): decision is Decision & { issueId: IssueId } => decision.issueId !== null;
