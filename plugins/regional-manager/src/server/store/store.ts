import { isDeepStrictEqual } from "node:util";
import type { PluginStorage } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { coordinatorSchema, listedCoordinatorSchema, notStartedSchema, type Coordinator, type ListedCoordinator, type NotStarted } from "../../contract.ts";
import { caughtUpSchema, type CaughtUp } from "../../model/compaction/caught-up.ts";
import { afterCompactionSchema, compactAtSchema, type AfterCompaction, type CompactAt } from "../../model/compaction/compact-at.ts";
import type { NewProfile, Profile } from "../../model/profile/profile.ts";
import { memoryRevisionSchema, type MemoryFile, type MemoryRevision, type MemoryVersion } from "../../model/memory-file.ts";
import { coordinatorIdSchema, type CoordinatorId, type Role } from "../../model/role.ts";
import { inboxStore } from "./inbox/inbox-store.ts";
import { decisionsOfIssue } from "./inbox/decision-rows.ts";
import type { Agent, AgentId } from "../../model/agent/agent.ts";
import type { HandoffId } from "../../model/agent/handoff.ts";
import { issueDecisions, type IssueDecision } from "../../model/decision.ts";
import { issueIdSchema, type IssueId } from "../../model/issue/issue.ts";
import type { IssueKey } from "../../model/issue/key/issue-key.ts";
import { attachmentsStore } from "./attachments-store.ts";
import { chatStore } from "./chat/chat-store.ts";
import { noteStore } from "./chat/note-store.ts";
import { agentsStore, bindRole, endAgent, insertAgent, insertTicket, type NewAgent } from "./issue/agents-store.ts";
import { checksStore, startCheck, startReview, supersedeChecks } from "./issue/checks-store.ts";
import { issuesStore } from "./issue/issues-store.ts";
import { commentsStore } from "./feed/comments-store.ts";
import { logStore } from "./feed/log-store.ts";
import { prStore } from "./issue/pr-store.ts";
import { APPEND_ONLY_MIGRATIONS } from "./migrations.ts";
import { lookFor, withAvatar } from "./avatars.ts";
import { jsonOrNull, nullableJson } from "./rows.ts";

export type Store = ReturnType<typeof openStore>;

export function openStore(storage: Pick<PluginStorage, "database" | "migrate">) {
  const db = () => storage.database();
  storage.migrate(db(), [...APPEND_ONLY_MIGRATIONS]);

  function coordinators(id: CoordinatorId | null): Coordinator[] {
    return db()
      .prepare(
        `SELECT c.id, COALESCE(ch.thread_id, r.thread_id) AS threadId, r.thread_id AS workThreadId, c.project_id AS projectId, c.description, c.avatar
           FROM coordinators c JOIN roles r ON r.ticket = c.ticket LEFT JOIN roles ch ON ch.ticket = c.chat_ticket
          WHERE r.thread_id IS NOT NULL AND (? IS NULL OR c.id = ?)
          ORDER BY c.created_at DESC, c.rowid DESC`,
      )
      .all(id, id)
      .map(toCoordinator);
  }

  const runs = (id: CoordinatorId): boolean => db().prepare("SELECT 1 FROM coordinators c JOIN roles r ON r.ticket = c.ticket WHERE c.id = ? AND r.thread_id IS NOT NULL").get(id) !== undefined;

  function compactAt(id: CoordinatorId): CompactAt | null {
    return compactAtRowSchema.parse(db().prepare("SELECT compact_at AS compactAt FROM coordinators WHERE id = ?").get(id)).compactAt;
  }

  function afterCompaction(id: CoordinatorId): AfterCompaction | null {
    return afterCompactionRowSchema.parse(db().prepare("SELECT after_compaction AS afterCompaction FROM coordinators WHERE id = ?").get(id)).afterCompaction;
  }

  const inbox = inboxStore(db);
  const { acceptance, forgetHistories, ...checks } = checksStore(db);
  const issues = issuesStore(db, acceptance);

  return {
    ...inbox,
    ...issues,
    ...agentsStore(db),
    ...checks,
    ...prStore(db),
    ...logStore(db),
    ...commentsStore(db),
    ...attachmentsStore(db),
    ...chatStore(db),
    ...noteStore(db),

    issueDecisions: (coordinatorId: CoordinatorId, id: IssueId): IssueDecision[] => issueDecisions(decisionsOfIssue(db, coordinatorId, id), issues.recordedDecisions(coordinatorId, id)),

    insertCoordinator({ id, ticket, name, description, avatar, createdAt }: { id: CoordinatorId; ticket: string; createdAt: number } & NewProfile): void {
      db().transaction(() => {
        insertTicket(db, ticket, { kind: "coordinator", coordinatorId: id }, createdAt);
        db()
          .prepare("INSERT INTO coordinators (id, ticket, project_id, name, description, avatar, created_at) VALUES (?, ?, '', ?, ?, ?, ?)")
          .run(id, ticket, name, description, JSON.stringify(lookFor(db, avatar)), createdAt);
      })();
    },

    startOf(id: CoordinatorId): { kind: "started"; threadId: string } | { kind: "not-started"; ticket: string; name: string } | null {
      const row = db()
        .prepare("SELECT c.ticket, c.name, COALESCE(ch.thread_id, r.thread_id) AS threadId FROM coordinators c JOIN roles r ON r.ticket = c.ticket LEFT JOIN roles ch ON ch.ticket = c.chat_ticket WHERE c.id = ?")
        .get(id);
      if (row === undefined) return null;
      const { ticket, name, threadId } = startRowSchema.parse(row);
      if (threadId !== null) return { kind: "started", threadId };
      return name === null ? null : { kind: "not-started", ticket, name };
    },

    startsOn(id: CoordinatorId, projectId: string, issueKey: IssueKey): void {
      db().prepare("UPDATE coordinators SET project_id = ?, issue_key = ? WHERE id = ?").run(projectId, issueKey, id);
    },

    setProfile(id: CoordinatorId, { description, avatar }: Omit<Profile, "name">): void {
      db().prepare("UPDATE coordinators SET description = ?, avatar = ? WHERE id = ?").run(description, JSON.stringify(avatar), id);
    },

    compactAt,

    setCompactAt(id: CoordinatorId, next: CompactAt | null, at: number): void {
      db().transaction(() => {
        if (isDeepStrictEqual(compactAt(id), next)) return;
        db().prepare("UPDATE coordinators SET compact_at = ? WHERE id = ?").run(jsonOrNull(next), id);
        inbox.insertEvent(id, { kind: "compact-at-changed", compactAt: next }, at);
      })();
    },

    showsEmptyStatuses(id: CoordinatorId): boolean {
      return showEmptyStatusesRowSchema.parse(db().prepare("SELECT show_empty_statuses AS show FROM coordinators WHERE id = ?").get(id)).show === 1;
    },

    setShowEmptyStatuses(id: CoordinatorId, show: boolean): void {
      db().prepare("UPDATE coordinators SET show_empty_statuses = ? WHERE id = ?").run(Number(show), id);
    },

    afterCompaction,

    compacted(id: CoordinatorId, afterTurnSeq: number): void {
      db().prepare("UPDATE coordinators SET after_compaction = ? WHERE id = ?").run(JSON.stringify({ kind: "awaiting", afterTurnSeq } satisfies AfterCompaction), id);
    },

    caughtUp(id: CoordinatorId): CaughtUp | null {
      return caughtUpRowSchema.parse(db().prepare("SELECT caught_up AS caughtUp FROM coordinators WHERE id = ?").get(id)).caughtUp;
    },

    needsYou(id: CoordinatorId): number | null {
      return needsYouRowSchema.parse(db().prepare("SELECT needs_you AS needsYou FROM coordinators WHERE id = ?").get(id)).needsYou;
    },

    countNeedsYou(id: CoordinatorId, count: number): boolean {
      return db().prepare("UPDATE coordinators SET needs_you = ? WHERE id = ? AND needs_you IS NOT ?").run(count, id, count).changes > 0;
    },

    markCaughtUp(id: CoordinatorId, eventIds: readonly number[], at: number, caughtUp: CaughtUp | null): void {
      db().transaction(() => {
        inbox.markRead(id, eventIds, at);
        db().prepare("UPDATE coordinators SET caught_up = ? WHERE id = ?").run(jsonOrNull(caughtUp), id);
      })();
    },

    measuredAfterCompaction(id: CoordinatorId, read: AfterCompaction, next: AfterCompaction): boolean {
      return db().transaction(() => {
        if (!isDeepStrictEqual(afterCompaction(id), read)) return false;
        db().prepare("UPDATE coordinators SET after_compaction = ? WHERE id = ?").run(JSON.stringify(next), id);
        return true;
      })();
    },

    rename(id: CoordinatorId, name: string): void {
      db().prepare("UPDATE coordinators SET name = ? WHERE id = ?").run(name, id);
    },

    coordinator: (id: CoordinatorId): Coordinator | null => coordinators(id)[0] ?? null,

    coordinators: (): Coordinator[] => coordinators(null),

    notStarted(): NotStarted[] {
      return db()
        .prepare(
          `SELECT c.id, c.name, c.description, c.avatar
             FROM coordinators c JOIN roles r ON r.ticket = c.ticket LEFT JOIN roles ch ON ch.ticket = c.chat_ticket
            WHERE r.thread_id IS NULL AND ch.thread_id IS NULL AND c.name IS NOT NULL
            ORDER BY c.created_at DESC, c.rowid DESC`,
        )
        .all()
        .map((row) => withAvatar(notStartedRowSchema.parse(row)));
    },

    listed(): ListedCoordinator[] {
      return db()
        .prepare(
          `SELECT c.id, COALESCE(ch.thread_id, r.thread_id) AS threadId, r.thread_id AS workThreadId, c.project_id AS projectId, c.description, c.avatar
             FROM coordinators c JOIN roles r ON r.ticket = c.ticket LEFT JOIN roles ch ON ch.ticket = c.chat_ticket
            WHERE r.thread_id IS NOT NULL OR ch.thread_id IS NOT NULL
            ORDER BY c.created_at DESC, c.rowid DESC`,
        )
        .all()
        .map((row) => withAvatar(listedCoordinatorSchema.extend({ avatar: z.string() }).parse(row)));
    },

    bindTicket(ticket: string, threadId: string, at: number): Role | null {
      return db().transaction(() => {
        const role = bindRole(db, ticket, threadId);
        if (role?.kind === "verifier") startCheck(db, role.checkId, threadId);
        if (role?.kind === "reviewer") startReview(db, role.checkId, threadId);
        if (role?.kind === "chat" && runs(role.coordinatorId)) inbox.insertEvent(role.coordinatorId, { kind: "chat-switched", on: true }, at);
        return role;
      })();
    },

    insertAgent(next: NewAgent): AgentId | null {
      return db().transaction(() => {
        const agentId = insertAgent(db, next);
        if (agentId !== null) supersedeChecks(db, next.coordinatorId, next.issueId);
        return agentId;
      })();
    },

    replaceAgent(holder: Pick<Agent, "coordinatorId" | "id" | "issueId">, left: HandoffId | null, next: NewAgent): AgentId | null {
      return db().transaction(() => {
        if (!endAgent(db, holder, "replaced", left, true, next.at)) return null;
        supersedeChecks(db, holder.coordinatorId, holder.issueId);
        const agentId = insertAgent(db, next);
        if (agentId === null) throw new Error(`${next.issueId} of ${next.coordinatorId} has another holder than ${holder.id}.`);
        return agentId;
      })();
    },

    removeCoordinator(id: CoordinatorId): void {
      db().transaction(() => {
        for (const table of ["events", "doorbells", "reminders", "chat_notes", "decisions", "pr_snapshots", "checks", "handoffs", "agents", "issue_relations", "issue_decisions", "issue_log", "comments", "issues", "memory_revisions", "fact_writes", "issue_writes", "attachment_files", "chat_replies"]) {
          db().prepare(`DELETE FROM ${table} WHERE coordinator_id = ?`).run(id);
        }
        db().prepare("DELETE FROM coordinators WHERE id = ?").run(id);
        db().prepare("DELETE FROM roles WHERE json_extract(role, '$.coordinatorId') = ?").run(id);
      })();
      forgetHistories(id);
    },

    factWrites(id: CoordinatorId): number {
      const row = db().prepare("SELECT writes FROM fact_writes WHERE coordinator_id = ?").get(id);
      return row === undefined ? 0 : z.object({ writes: z.number().int() }).parse(row).writes;
    },

    everyFactWrites(): Map<CoordinatorId, number> {
      const rows = db().prepare("SELECT coordinator_id AS id, writes FROM fact_writes").all();
      return new Map(rows.map((row) => factWritesRowSchema.parse(row)).map(({ id, writes }) => [id, writes]));
    },

    issueWrites(id: CoordinatorId): Map<IssueId, number> {
      const rows = db().prepare("SELECT issue_id AS issueId, writes FROM issue_writes WHERE coordinator_id = ?").all(id);
      return new Map(rows.map((row) => issueWritesRowSchema.parse(row)).map(({ issueId, writes }) => [issueId, writes]));
    },

    memoryRevision(id: CoordinatorId, file: MemoryFile, version: MemoryVersion): MemoryRevision {
      const row = db()
        .prepare(
          `INSERT INTO memory_revisions (coordinator_id, file, version, revision) VALUES (?, ?, ?, 1)
             ON CONFLICT (coordinator_id, file) DO UPDATE
             SET revision = revision + (version IS NOT excluded.version), version = excluded.version
           RETURNING revision`,
        )
        .get(id, file, version);
      return z.object({ revision: memoryRevisionSchema }).parse(row).revision;
    },
  };
}

const toCoordinator = (row: unknown): Coordinator => withAvatar(coordinatorSchema.extend({ avatar: z.string() }).parse(row));
const compactAtRowSchema = z.object({ compactAt: nullableJson(compactAtSchema) });
const showEmptyStatusesRowSchema = z.object({ show: z.number() });
const afterCompactionRowSchema = z.object({ afterCompaction: nullableJson(afterCompactionSchema) });

const caughtUpRowSchema = z.object({ caughtUp: nullableJson(caughtUpSchema) });
const needsYouRowSchema = z.object({ needsYou: z.number().int().nonnegative().nullable() });
const notStartedRowSchema = notStartedSchema.extend({ avatar: z.string() });
const factWritesRowSchema = z.object({ id: coordinatorIdSchema, writes: z.number().int() });
const issueWritesRowSchema = z.object({ issueId: issueIdSchema, writes: z.number().int() });
const startRowSchema = z.object({ ticket: z.string(), name: z.string().nullable(), threadId: z.string().nullable() });
