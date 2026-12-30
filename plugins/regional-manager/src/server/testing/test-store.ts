import type Database from "better-sqlite3";
import { z } from "zod";
import type { PluginStorage } from "@get-bb/plugin-sdk";
import { memoryStorage } from "./memory-storage.ts";
import { randomUUID } from "node:crypto";
import type { AgentId } from "../../model/agent/agent.ts";
import { handoffIdSchema } from "../../model/agent/handoff.ts";
import { decisionIdSchema, type DecisionId } from "../../model/decision.ts";
import type { Check } from "../../model/verdict/check.ts";
import type { ReviewFinding, triageSchema } from "../../model/verdict/review.ts";
import type { Issue, IssueId, NewIssue } from "../../model/issue/issue.ts";
import { issueKeySchema } from "../../model/issue/key/issue-key.ts";
import type { Avatar } from "../../model/profile/avatar.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";
import type { StoredEvent } from "../../model/inbox/inbox-event.ts";
import { openStore, type Store } from "../store/store.ts";

export const MANAGER = coordinatorIdSchema.parse("6f1c2a52-6b8e-4c43-9a51-1d6a3c0b7e10");
export const OTHER_MANAGER = coordinatorIdSchema.parse("9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

export const AVATAR: Avatar = { kind: "blob", shape: "circle", hue: "purple", expression: "neutral" };

export const EXECUTION = { providerId: "codex", model: "gpt-5.4", reasoningLevel: "medium" };

export function freshStore() {
  const { db, storage } = memoryStorage();
  const store = openStore(storage);
  for (const [id, n] of [[MANAGER, 1], [OTHER_MANAGER, 2]] as const) {
    store.insertCoordinator({ id, ticket: `manager-${n}`, name: `Manager ${n}`, description: null, avatar: AVATAR, createdAt: 1_000 });
    store.startsOn(id, "prj_1", issueKeySchema.parse("WEB"));
    store.bindTicket(`manager-${n}`, `thr_manager_${n}`, 1_000);
  }
  return { db, storage, store };
}

export const newIssue = (over: Partial<NewIssue> = {}): NewIssue => ({
  kind: "build",
  title: "Add retries",
  description: "Failed webhook deliveries are lost.",
  brief: "Retry failed deliveries with backoff.",
  doneCriteria: ["npm test passes"],
  verifier: null,
  reviewer: null,
  jira: null,
  rest: "todo",
  parentId: null,
  dependsOn: [],
  ...over,
});

export function filedIssue(store: Store, coordinatorId: CoordinatorId, issue: NewIssue, at: number): Issue {
  const filed = store.insertIssue(coordinatorId, issue, new Map(), at);
  if ("refused" in filed) throw new Error(filed.refused);
  return filed.issue;
}

export function startAgent(store: Store, issueId: IssueId, ticket: string, coordinatorId = MANAGER): AgentId {
  const id = store.insertAgent({ coordinatorId, issueId, ticket, placement: { kind: "worktree" }, base: { kind: "default" }, checkout: { environmentId: null, branch: null, head: null }, execution: EXECUTION, at: 2_000 });
  if (id === null) throw new Error(`${issueId} already has an agent`);
  store.bindTicket(ticket, `thr_${ticket}`, 1_000);
  return id;
}

export function failWrites(db: Database.Database, op: "INSERT" | "UPDATE" | "DELETE", table: string, when = "1"): () => void {
  const trigger = `fail_${op}_${table}`;
  db.exec(`CREATE TRIGGER ${trigger} BEFORE ${op} ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  return () => db.exec(`DROP TRIGGER ${trigger}`);
}

export function askedOnNoIssue(storage: Pick<PluginStorage, "database">, coordinatorId: CoordinatorId, question: string, options: readonly string[], at: number): DecisionId {
  const row = storage
    .database()
    .prepare("INSERT INTO decisions (coordinator_id, issue_id, question, options, asked_at) VALUES (?, NULL, ?, ?, ?) RETURNING id")
    .get(coordinatorId, question, JSON.stringify(options.map((label) => ({ label, details: null }))), at);
  return decisionIdSchema.parse(`d${z.object({ id: z.number().int() }).parse(row).id}`);
}

export function verifyOff(storage: Pick<PluginStorage, "database">, id: CoordinatorId): void {
  storage.database().prepare("UPDATE coordinators SET verify = 0 WHERE id = ?").run(id);
}

export function takeUnread(store: Pick<Store, "unread" | "markRead">, coordinatorId: CoordinatorId, at: number = Date.now()): StoredEvent[] {
  const events = store.unread(coordinatorId);
  store.markRead(coordinatorId, events.map(({ id }) => id), at);
  return events;
}

export const passWithShouldFix = (store: Store, issueId: IssueId, agentId: AgentId, n: number, at: number, coordinatorId = MANAGER): Check =>
  settledRound(store, { coordinatorId, issueId, agentId, n, at }, { title: "Log each retry", severity: "should-fix", claim: "Log each retry." }, { result: "confirmed", reason: "Nobody sees a retry." });

export const failOnMustFix = (store: Store, issueId: IssueId, agentId: AgentId, n: number, at: number, coordinatorId = MANAGER): Check =>
  settledRound(store, { coordinatorId, issueId, agentId, n, at }, { title: "The backoff never caps", severity: "must-fix", claim: "The backoff never caps." }, { result: "anchored", anchor: "brief", steps: null, reason: "The brief says retries back off." });

export const failOnDirtyTree = (store: Store, issueId: IssueId, agentId: AgentId, n: number, at: number, coordinatorId = MANAGER): Check =>
  settledRound(store, { coordinatorId, issueId, agentId, n, at }, { title: "Name the constant", severity: "nit", claim: "Name the constant." }, { result: "confirmed", reason: "It reads better." }, ["src/scratch.ts"]);

function settledRound(
  store: Store,
  { coordinatorId, issueId, agentId, n, at }: { coordinatorId: CoordinatorId; issueId: IssueId; agentId: AgentId; n: number; at: number },
  finding: Pick<ReviewFinding, "title" | "severity" | "claim">,
  triage: z.infer<typeof triageSchema>,
  changedFiles: string[] = [],
): Check {
  const headSha = "a".repeat(40);
  const checkout = { headSha, changedFiles, changedFileCount: changedFiles.length };
  const handoff = { id: handoffIdSchema.parse(randomUUID()), coordinatorId, issueId, agentId, at, turnSeq: n, changes: null, summary: "Retries land", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };
  const check = store.insertHandoff({ ...handoff, status: "done", delivery: { kind: "commit", headSha, prUrl: null } }, { kind: "read", branch: null, checkout }, null);
  if (check === null) throw new Error(`${issueId}'s done handoff made no check`);
  const on = { coordinatorId, issueId, checkId: check.id };
  const of = coordinatorId === MANAGER ? `${n}` : `${n}-${coordinatorId}`;
  store.insertCheckerTicket(`reviewer-${of}`, { kind: "reviewer", ...on }, at);
  store.bindTicket(`reviewer-${of}`, `thr_reviewer-${of}`, 1_000);
  const model = { providerId: "codex", model: "gpt-default" };
  store.receiveReview(check.id, `thr_reviewer-${of}`, { findings: [{ file: "src/retry.ts", line: 10, origin: "new", ...finding }], earlier: [] }, model, at);
  store.insertCheckerTicket(`verifier-${of}`, { kind: "verifier", ...on }, at);
  store.bindTicket(`verifier-${of}`, `thr_verifier-${of}`, 1_000);
  const criteria = [{ criterion: "npm test passes", result: "pass" as const, shows: "Ran it.", evidence: "ok" }];
  store.receiveVerdict(check.id, { state: "returned", attachments: [], verifierThreadId: `thr_verifier-${of}`, headSha, checkout, criteria, blocking: [], findings: [], triage: [triage], model, sameModel: false }, at);
  if (store.settleReturned(check.id, { kind: "checked", refused: null, ci: { kind: "none" } }, at, null) === null) throw new Error(`${issueId}'s round didn't settle`);
  return check;
}

