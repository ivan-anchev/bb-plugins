// The plugin's SQLite, the authority on which thread holds which role. Every SQL statement lives
// under store/, and rows are parsed into model types there and nowhere else. This file opens the
// database, keeps the regional managers themselves, and composes the parts: issues, agents,
// checks, pull requests and the inbox.
import { isDeepStrictEqual } from "node:util";
import type { PluginStorage } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { coordinatorSchema, listedCoordinatorSchema, notStartedSchema, type Coordinator, type ListedCoordinator, type NotStarted } from "../../contract.ts";
import { afterCompactionSchema, compactAtSchema, type AfterCompaction, type CompactAt } from "../../model/compaction/compact-at.ts";
import type { NewProfile, Profile } from "../../model/profile/profile.ts";
import { memoryRevisionSchema, type MemoryFile, type MemoryRevision, type MemoryVersion } from "../../model/memory-file.ts";
import { coordinatorIdSchema, type CoordinatorId, type Role } from "../../model/role.ts";
import { inboxStore } from "./inbox/inbox-store.ts";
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
import { issueKeysStore } from "./issue/keys/issue-keys-store.ts";
import { issuesStore } from "./issue/issues-store.ts";
import { commentsStore } from "./feed/comments-store.ts";
import { logStore } from "./feed/log-store.ts";
import { prStore } from "./issue/pr-store.ts";
import { MIGRATIONS } from "./migrations.ts";
import { lookFor, upgradeOldLooks, withAvatar } from "./avatars.ts";
import { jsonOrNull, nullableJson } from "./rows.ts";

export type Store = ReturnType<typeof openStore>;

export function openStore(storage: Pick<PluginStorage, "database" | "migrate">) {
  // The host closes the handle on reload and reopens it on the next call, so never keep it.
  const db = () => storage.database();
  storage.migrate(db(), [...MIGRATIONS]);
  upgradeOldLooks(db);

  /** why the work thread from the manager's role and the other from its chat's: a manager's model runs in the thread its ticket binds, which is also the one the user opens until its chat is bound. */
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

  /** Whether the manager runs: its own thread, the one its ticket binds, is bound. */
  const runs = (id: CoordinatorId): boolean => db().prepare("SELECT 1 FROM coordinators c JOIN roles r ON r.ticket = c.ticket WHERE c.id = ? AND r.thread_id IS NOT NULL").get(id) !== undefined;

  function compactAt(id: CoordinatorId): CompactAt | null {
    return compactAtRowSchema.parse(db().prepare("SELECT compact_at AS compactAt FROM coordinators WHERE id = ?").get(id)).compactAt;
  }

  function afterCompaction(id: CoordinatorId): AfterCompaction | null {
    return afterCompactionRowSchema.parse(db().prepare("SELECT after_compaction AS afterCompaction FROM coordinators WHERE id = ?").get(id)).afterCompaction;
  }

  const inbox = inboxStore(db);
  const { acceptance, ...checks } = checksStore(db);
  const issues = issuesStore(db, acceptance);

  return {
    ...inbox,
    ...issues,
    ...agentsStore(db),
    ...checks,
    ...prStore(db),
    ...issueKeysStore(db),
    ...logStore(db),
    ...commentsStore(db),
    ...attachmentsStore(db),
    ...chatStore(db),
    ...noteStore(db),

    /** The issue's decisions, its one list, oldest first: the questions put to the user naming it, answered or not, and the decisions recorded on it. */
    issueDecisions: (coordinatorId: CoordinatorId, id: IssueId): IssueDecision[] => issueDecisions(id, inbox.decisions(coordinatorId), issues.recordedDecisions(coordinatorId, id)),

    /**
     * A regional manager not started yet, with its profile and its unbound ticket, together or not at
     * all; an `auto` avatar picked against the looks stored, in the same transaction (lookFor).
     */
    insertCoordinator({ id, ticket, name, description, avatar, createdAt }: { id: CoordinatorId; ticket: string; createdAt: number } & NewProfile): void {
      db().transaction(() => {
        insertTicket(db, ticket, { kind: "coordinator", coordinatorId: id }, createdAt);
        db()
          .prepare("INSERT INTO coordinators (id, ticket, project_id, name, description, avatar, created_at) VALUES (?, ?, '', ?, ?, ?, ?)")
          .run(id, ticket, name, description, JSON.stringify(lookFor(db, avatar)), createdAt);
      })();
    },

    /**
     * Where the regional manager's start stands: started, with the thread the user opens it in (its
     * chat, which a manager started in one has before its work thread, or its own thread); not
     * started, with the ticket and the name its thread is spawned with; or null: there is no such
     * regional manager, or it is one 0.3.0 left waiting for its goal, with no name, whose upgrade
     * hasn't run yet (held-managers.ts).
     */
    startOf(id: CoordinatorId): { kind: "started"; threadId: string } | { kind: "not-started"; ticket: string; name: string } | null {
      const row = db()
        .prepare("SELECT c.ticket, c.name, COALESCE(ch.thread_id, r.thread_id) AS threadId FROM coordinators c JOIN roles r ON r.ticket = c.ticket LEFT JOIN roles ch ON ch.ticket = c.chat_ticket WHERE c.id = ?")
        .get(id);
      if (row === undefined) return null;
      const { ticket, name, threadId } = startRowSchema.parse(row);
      if (threadId !== null) return { kind: "started", threadId };
      return name === null ? null : { kind: "not-started", ticket, name };
    },

    /**
     * The project a regional manager not started yet starts on, and the issue key taken from its name
     * (issue-key.ts), written before its thread is spawned so its row is whole once the thread binds.
     */
    startsOn(id: CoordinatorId, projectId: string, issueKey: IssueKey): void {
      db().prepare("UPDATE coordinators SET project_id = ?, issue_key = ? WHERE id = ?").run(projectId, issueKey, id);
    },

    /** Replaces what the plugin keeps of the regional manager's profile but its name. */
    setProfile(id: CoordinatorId, { description, avatar }: Omit<Profile, "name">): void {
      db().prepare("UPDATE coordinators SET description = ?, avatar = ? WHERE id = ?").run(description, JSON.stringify(avatar), id);
    },

    /** When the regional manager's context is compacted (null: the default). why throw: callers check the id first. */
    compactAt,

    /** Sets when the regional manager's context is compacted (null: back to the default), and records the change for it, together. Setting what is already set records nothing. */
    setCompactAt(id: CoordinatorId, next: CompactAt | null, at: number): void {
      db().transaction(() => {
        if (isDeepStrictEqual(compactAt(id), next)) return;
        db().prepare("UPDATE coordinators SET compact_at = ? WHERE id = ?").run(jsonOrNull(next), id);
        inbox.insertEvent(id, { kind: "compact-at-changed", compactAt: next }, at);
      })();
    },

    /** Whether the regional manager's Board shows its empty statuses. why throw: callers check the id first. */
    showsEmptyStatuses(id: CoordinatorId): boolean {
      return showEmptyStatusesRowSchema.parse(db().prepare("SELECT show_empty_statuses AS show FROM coordinators WHERE id = ?").get(id)).show === 1;
    },

    /** Shows or hides the empty statuses on the regional manager's Board. Nothing else reads it, so nothing is recorded for the manager. */
    setShowEmptyStatuses(id: CoordinatorId, show: boolean): void {
      db().prepare("UPDATE coordinators SET show_empty_statuses = ? WHERE id = ?").run(Number(show), id);
    },

    /** What the plugin knows of its own last compaction of the manager (null: it never compacted it), which the loop guard reads (compactionDue). */
    afterCompaction,

    /** The plugin compacted the manager's context before a wake, the latest turn then having started at `afterTurnSeq`: the guard waits for that wake's turn to be measured. */
    compacted(id: CoordinatorId, afterTurnSeq: number): void {
      db().prepare("UPDATE coordinators SET after_compaction = ? WHERE id = ?").run(JSON.stringify({ kind: "awaiting", afterTurnSeq } satisfies AfterCompaction), id);
    },

    /**
     * Replaces what the plugin knows of its last compaction of the manager with `next`, if it is
     * still `read`, what its caller decided on. why: a reading begun before the plugin compacted
     * again, or before another reading landed, must not overwrite what came since. Says whether it did.
     */
    measuredAfterCompaction(id: CoordinatorId, read: AfterCompaction, next: AfterCompaction): boolean {
      return db().transaction(() => {
        if (!isDeepStrictEqual(afterCompaction(id), read)) return false;
        db().prepare("UPDATE coordinators SET after_compaction = ? WHERE id = ?").run(JSON.stringify(next), id);
        return true;
      })();
    },

    /** Renames a regional manager in the store: the name its thread is spawned with; once a thread is titled with it, that title is its name, which bb keeps. */
    rename(id: CoordinatorId, name: string): void {
      db().prepare("UPDATE coordinators SET name = ? WHERE id = ?").run(name, id);
    },

    /** The regional manager, once its thread is bound; null before. Every wake, poll, tool and board or memory read reaches it through here or coordinators, so none reaches one with no thread. */
    coordinator: (id: CoordinatorId): Coordinator | null => coordinators(id)[0] ?? null,

    /** Every regional manager whose thread is bound, newest first. */
    coordinators: (): Coordinator[] => coordinators(null),

    /** Every regional manager not started yet, newest first: it has no thread, neither its own nor a chat. */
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

    /**
     * Every started regional manager as the panel and the managers' readers list them, newest first:
     * each one coordinators lists, and each started in a chat whose work thread is still to start,
     * its work thread null.
     */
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

    /**
     * Every regional manager the 0.3.0 upgrade looks at (held-managers.ts): each one 0.3.0 flagged as
     * waiting for its goal, with its thread or none, and each with a thread.
     */
    upgradeCandidates(): { id: CoordinatorId; ticket: string; threadId: string | null; flagged: boolean }[] {
      return db()
        .prepare("SELECT c.id, c.ticket, r.thread_id AS threadId, c.awaiting_goal AS flagged FROM coordinators c JOIN roles r ON r.ticket = c.ticket WHERE c.awaiting_goal = 1 OR r.thread_id IS NOT NULL")
        .all()
        .map((row) => candidateRowSchema.parse(row));
    },

    /** A 0.3.0 regional manager whose thread had its goal: it waits for nothing, and keeps its thread and role. */
    goalGiven(id: CoordinatorId): void {
      db().prepare("UPDATE coordinators SET awaiting_goal = 0 WHERE id = ?").run(id);
    },

    /**
     * Makes a 0.3.0 regional manager on `ticket` one not started yet, named `name`: that ticket gives
     * way to the new unbound `next`, so the thread it had, if any, never holds its role again.
     * Together or not at all; a second call, once the ticket gave way, changes nothing.
     */
    unhold(id: CoordinatorId, ticket: string, name: string, next: string, at: number): void {
      db().transaction(() => {
        if (db().prepare("SELECT 1 FROM coordinators WHERE id = ? AND ticket = ?").get(id, ticket) === undefined) return;
        insertTicket(db, next, { kind: "coordinator", coordinatorId: id }, at);
        db().prepare("UPDATE coordinators SET ticket = ?, name = ?, project_id = '', awaiting_goal = 0 WHERE id = ?").run(next, name, id);
        db().prepare("DELETE FROM roles WHERE ticket = ?").run(ticket);
      })();
    },

    /**
     * Gives the ticket's role to the thread, and returns that role. Idempotent: a ticket binds once,
     * so a second call, or a call naming another thread, changes nothing and returns null. An ended
     * agent's ticket never binds (see bindRole). A verifier's check, or a reviewer's review, starts
     * running in the thread as it binds, unless its check was superseded meanwhile; a manager already
     * running is told it has a chat, at `at`. why not one whose chat comes first, as a start's does:
     * its work thread starts after, with the chat's rules from its first session (roles.ts).
     */
    bindTicket(ticket: string, threadId: string, at: number): Role | null {
      return db().transaction(() => {
        const role = bindRole(db, ticket, threadId);
        if (role?.kind === "verifier") startCheck(db, role.checkId, threadId);
        if (role?.kind === "reviewer") startReview(db, role.checkId, threadId);
        if (role?.kind === "chat" && runs(role.coordinatorId)) inbox.insertEvent(role.coordinatorId, { kind: "chat-switched", on: true }, at);
        return role;
      })();
    },

    /**
     * The agent, holding its issue, and its unbound ticket (see insertAgent), superseding every check
     * of the issue still waiting, together: the new agent's work makes them moot. Null, with nothing
     * written, when an agent already holds the issue: two starts at once give one agent.
     */
    insertAgent(next: NewAgent): AgentId | null {
      return db().transaction(() => {
        const agentId = insertAgent(db, next);
        if (agentId !== null) supersedeChecks(db, next.coordinatorId, next.issueId);
        return agentId;
      })();
    },

    /**
     * A handover, together or not at all: ends the holder as replaced, leaving `left` (its current
     * handoff, or null), supersedes every check of the issue still waiting, and inserts the new
     * agent. Returns the new agent; null when the holder no longer holds its issue, and then nothing
     * is written. The handover stopped the issue's verifiers before.
     */
    replaceAgent(holder: Pick<Agent, "coordinatorId" | "id" | "issueId">, left: HandoffId | null, next: NewAgent): AgentId | null {
      return db().transaction(() => {
        // why placed: the issue passes to the new agent, so it neither rests in Todo nor tells the manager, who handed it over.
        if (!endAgent(db, holder, "replaced", left, true, next.at)) return null;
        supersedeChecks(db, holder.coordinatorId, holder.issueId);
        const agentId = insertAgent(db, next);
        // why throw, which rolls the transaction back: the holder ended just now in it, and an issue has one holder.
        if (agentId === null) throw new Error(`${next.issueId} of ${next.coordinatorId} has another holder than ${holder.id}.`);
        return agentId;
      })();
    },

    /**
     * Removes a regional manager whose thread bb deleted, or one not started yet the user deleted, and everything it owns, together. bb
     * deletes its agents and verifiers with it, so nothing it holds can be acted on, and a doorbell
     * to it would fail on every tick. why children first: the handle enforces foreign keys. why
     * fact_writes and issue_writes after the rest: deleting them counts writes there.
     */
    removeCoordinator(id: CoordinatorId): void {
      db().transaction(() => {
        for (const table of ["events", "doorbells", "reminders", "decisions", "pr_snapshots", "checks", "handoffs", "agents", "issue_relations", "issue_decisions", "issue_log", "comments", "issues", "memory_revisions", "fact_writes", "issue_writes", "attachment_files", "chat_notes", "chat_replies"]) {
          db().prepare(`DELETE FROM ${table} WHERE coordinator_id = ?`).run(id);
        }
        db().prepare("DELETE FROM coordinators WHERE id = ?").run(id);
        db().prepare("DELETE FROM roles WHERE json_extract(role, '$.coordinatorId') = ?").run(id);
      })();
    },

    /** How many times the regional manager's issue facts were written (migrations.ts fact_writes): every write a status can follow moves it as it commits. */
    factWrites(id: CoordinatorId): number {
      const row = db().prepare("SELECT writes FROM fact_writes WHERE coordinator_id = ?").get(id);
      return row === undefined ? 0 : z.object({ writes: z.number().int() }).parse(row).writes;
    },

    /** factWrites of every regional manager, by manager; one never written is absent. */
    everyFactWrites(): Map<CoordinatorId, number> {
      const rows = db().prepare("SELECT coordinator_id AS id, writes FROM fact_writes").all();
      return new Map(rows.map((row) => factWritesRowSchema.parse(row)).map(({ id, writes }) => [id, writes]));
    },

    /** How many times each of the regional manager's issues' feed facts were written (migrations.ts issue_writes), by issue; an issue never written is absent. */
    issueWrites(id: CoordinatorId): Map<IssueId, number> {
      const rows = db().prepare("SELECT issue_id AS issueId, writes FROM issue_writes WHERE coordinator_id = ?").all(id);
      return new Map(rows.map((row) => issueWritesRowSchema.parse(row)).map(({ issueId, writes }) => [issueId, writes]));
    },

    /**
     * The file's revision, now that it reads as `version`: the same while it stays that version, one
     * more each time it is seen at another. why one statement: no other read can see the old
     * revision with the new version, so two sightings of one version always share a revision.
     */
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
const notStartedRowSchema = notStartedSchema.extend({ avatar: z.string() });
const factWritesRowSchema = z.object({ id: coordinatorIdSchema, writes: z.number().int() });
const issueWritesRowSchema = z.object({ issueId: issueIdSchema, writes: z.number().int() });
const startRowSchema = z.object({ ticket: z.string(), name: z.string().nullable(), threadId: z.string().nullable() });
const candidateRowSchema = z.object({ id: coordinatorSchema.shape.id, ticket: z.string(), threadId: z.string().nullable(), flagged: z.number().transform((flag) => flag === 1) });
