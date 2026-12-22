import { z } from "zod";
import type { CopiedFile } from "../../../model/attachment.ts";
import type { Decision, DecisionId, NewDecision, Outcome } from "../../../model/decision.ts";
import { inboxEventSchema, type InboxEvent, type StoredEvent } from "../../../model/inbox/inbox-event.ts";
import { ownTreeEventAfter, type OwnTreeEvent } from "../../../model/inbox/own-tree.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import { unblockedSince } from "../../../model/issue/relations.ts";
import type { IssueView } from "../../../model/issue/status.ts";
import { nextDue, reminderIdSchema, type Reminder, type ReminderId } from "../../../model/reminder.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { insertFiles } from "../attachments-store.ts";
import { knownCloses, rememberCloses } from "../issue/issues-store.ts";
import { json, rowIdOf, type Db } from "../rows.ts";
import { decisionOf, decisionsOf, insertDecision, settle } from "./decision-rows.ts";

export function insertEvent(db: Db, coordinatorId: CoordinatorId, event: InboxEvent, at: number): void {
  db().prepare("INSERT INTO events (coordinator_id, event, at) VALUES (?, ?, ?)").run(coordinatorId, JSON.stringify(event), at);
}

export function inboxStore(db: Db) {
  function lastOwnTreeEvent(coordinatorId: CoordinatorId): { at: number; event: OwnTreeEvent } | null {
    const row = db()
      .prepare(
        `SELECT id, at, event FROM events
          WHERE coordinator_id = ? AND json_extract(event, '$.kind') IN ('coordinator-edited-files', 'coordinator-tree-clean')
          ORDER BY id DESC LIMIT 1`,
      )
      .get(coordinatorId);
    if (row === undefined) return null;
    const { at, event } = toEvent(row);
    if (event.kind !== "coordinator-edited-files" && event.kind !== "coordinator-tree-clean") throw new Error(`The event ${event.kind} is not about the working tree`);
    return { at, event };
  }

  return {
    insertEvent: (coordinatorId: CoordinatorId, event: InboxEvent, at: number): void => insertEvent(db, coordinatorId, event, at),

    lastOwnTreeEvent,

    eventsOfIssue(coordinatorId: CoordinatorId, issueId: IssueId): StoredEvent[] {
      return db()
        .prepare("SELECT id, at, event FROM events WHERE coordinator_id = ? AND json_extract(event, '$.issueId') = ? ORDER BY id")
        .all(coordinatorId, issueId)
        .map(toEvent);
    },

    recordOwnTree(coordinatorId: CoordinatorId, fileCount: number, at: number): boolean {
      return db().transaction(() => {
        const event = ownTreeEventAfter(lastOwnTreeEvent(coordinatorId)?.event ?? null, fileCount);
        if (event !== null) insertEvent(db, coordinatorId, event, at);
        return event !== null;
      })();
    },

    recordUnblocked(coordinatorId: CoordinatorId, views: readonly IssueView[], at: number): boolean {
      return db().transaction(() => {
        const { unblocked, learned } = unblockedSince(knownCloses(db, coordinatorId), views);
        rememberCloses(db, coordinatorId, learned);
        for (const unblocking of unblocked) insertEvent(db, coordinatorId, { kind: "unblocked", ...unblocking }, at);
        return unblocked.length > 0;
      })();
    },

    unannounced(coordinatorId: CoordinatorId): StoredEvent[] {
      return db().prepare("SELECT id, at, event FROM events WHERE coordinator_id = ? AND announced_at IS NULL AND read_at IS NULL ORDER BY id").all(coordinatorId).map(toEvent);
    },

    coordinatorsToRing(): CoordinatorId[] {
      return db()
        .prepare("SELECT DISTINCT coordinator_id AS id FROM events WHERE announced_at IS NULL AND read_at IS NULL")
        .all()
        .map((row) => z.object({ id: coordinatorIdSchema }).parse(row).id);
    },

    announce(coordinatorId: CoordinatorId, eventIds: readonly number[], queuedMessageId: string | null, at: number): void {
      db().transaction(() => {
        const mark = db().prepare("UPDATE events SET announced_at = ?, doorbell = ? WHERE id = ?");
        for (const eventId of eventIds) mark.run(at, queuedMessageId, eventId);
        if (queuedMessageId !== null) db().prepare("INSERT INTO doorbells (coordinator_id, queued_message_id) VALUES (?, ?)").run(coordinatorId, queuedMessageId);
      })();
    },

    unread(coordinatorId: CoordinatorId): StoredEvent[] {
      return db().prepare("SELECT id, at, event FROM events WHERE coordinator_id = ? AND read_at IS NULL ORDER BY id").all(coordinatorId).map(toEvent);
    },

    markRead(coordinatorId: CoordinatorId, eventIds: readonly number[], at: number): void {
      db().transaction(() => {
        const mark = db().prepare("UPDATE events SET read_at = ? WHERE coordinator_id = ? AND id = ? AND read_at IS NULL");
        for (const eventId of eventIds) mark.run(at, coordinatorId, eventId);
      })();
    },

    announcesUnread(coordinatorId: CoordinatorId, queuedMessageId: string): boolean {
      return db().prepare("SELECT 1 FROM events WHERE coordinator_id = ? AND read_at IS NULL AND doorbell = ? LIMIT 1").get(coordinatorId, queuedMessageId) !== undefined;
    },

    doorbell(coordinatorId: CoordinatorId): string | null {
      const row = db().prepare("SELECT queued_message_id AS id FROM doorbells WHERE coordinator_id = ?").get(coordinatorId);
      return row === undefined ? null : z.object({ id: z.string() }).parse(row).id;
    },

    doorbells(): { coordinatorId: CoordinatorId; workThreadId: string; queuedMessageId: string }[] {
      return db()
        .prepare(
          `SELECT d.coordinator_id AS coordinatorId, r.thread_id AS workThreadId, d.queued_message_id AS queuedMessageId
             FROM doorbells d JOIN coordinators c ON c.id = d.coordinator_id JOIN roles r ON r.ticket = c.ticket`,
        )
        .all()
        .map((row) => z.object({ coordinatorId: coordinatorIdSchema, workThreadId: z.string(), queuedMessageId: z.string() }).parse(row));
    },

    clearDoorbell(queuedMessageId: string): CoordinatorId | null {
      const row = db().prepare("DELETE FROM doorbells WHERE queued_message_id = ? RETURNING coordinator_id AS id").get(queuedMessageId);
      return row === undefined ? null : z.object({ id: coordinatorIdSchema }).parse(row).id;
    },

    reopenDoorbell(queuedMessageId: string): void {
      db().transaction(() => {
        const row = db().prepare("DELETE FROM doorbells WHERE queued_message_id = ? RETURNING coordinator_id AS id").get(queuedMessageId);
        if (row === undefined) return;
        const { id } = z.object({ id: coordinatorIdSchema }).parse(row);
        db().prepare("UPDATE events SET announced_at = NULL, doorbell = NULL WHERE coordinator_id = ? AND read_at IS NULL").run(id);
      })();
    },

    insertReminder(coordinatorId: CoordinatorId, { note, dueAt, everyMs }: Omit<Reminder, "id">): Reminder {
      const row = db().prepare(`INSERT INTO reminders (coordinator_id, note, due_at, every_ms) VALUES (?, ?, ?, ?) RETURNING ${REMINDER_COLUMNS}`).get(coordinatorId, note, dueAt, everyMs);
      return toReminder(row);
    },

    reminders(coordinatorId: CoordinatorId): Reminder[] {
      return db().prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE coordinator_id = ? ORDER BY due_at, id`).all(coordinatorId).map(toReminder);
    },

    cancelReminder(coordinatorId: CoordinatorId, id: ReminderId): Reminder | null {
      const row = db().prepare(`DELETE FROM reminders WHERE id = ? AND coordinator_id = ? RETURNING ${REMINDER_COLUMNS}`).get(rowIdOf(id), coordinatorId);
      return row === undefined ? null : toReminder(row);
    },

    dueReminders(now: number): { id: ReminderId; coordinatorId: CoordinatorId; workThreadId: string }[] {
      return db()
        .prepare(
          `SELECT m.id, m.coordinator_id AS coordinatorId, r.thread_id AS workThreadId
             FROM reminders m JOIN coordinators c ON c.id = m.coordinator_id JOIN roles r ON r.ticket = c.ticket
            WHERE m.due_at <= ? AND r.thread_id IS NOT NULL
            ORDER BY m.due_at, m.id`,
        )
        .all(now)
        .map((row) => z.object({ id: reminderRowIdSchema, coordinatorId: coordinatorIdSchema, workThreadId: z.string() }).parse(row));
    },

    fireReminder(id: ReminderId, now: number): void {
      db().transaction(() => {
        const row = db().prepare(`SELECT ${REMINDER_COLUMNS}, coordinator_id AS coordinatorId FROM reminders WHERE id = ? AND due_at <= ?`).get(rowIdOf(id), now);
        if (row === undefined) return;
        const { coordinatorId, ...reminder } = reminderRowSchema.extend({ coordinatorId: coordinatorIdSchema }).parse(row);
        insertEvent(db, coordinatorId, { kind: "reminder", reminderId: reminder.id, note: reminder.note, dueAt: reminder.dueAt, everyMs: reminder.everyMs }, now);
        const next = nextDue(reminder, now);
        if (next === null) db().prepare("DELETE FROM reminders WHERE id = ?").run(rowIdOf(id));
        else db().prepare("UPDATE reminders SET due_at = ? WHERE id = ?").run(next, rowIdOf(id));
      })();
    },

    insertDecision: (coordinatorId: CoordinatorId, asked: Omit<NewDecision, "cap">, images: readonly CopiedFile[], at: number): Decision =>
      db().transaction(() => {
        insertFiles(db, coordinatorId, images);
        return insertDecision(db, coordinatorId, { ...asked, cap: null }, at);
      })(),

    decision: (id: DecisionId): Decision | null => decisionOf(db, id),

    decisions: (coordinatorId: CoordinatorId): Decision[] => decisionsOf(db, coordinatorId),

    settleDecision(coordinatorId: CoordinatorId, id: DecisionId, outcome: Outcome): "settled" | "already-settled" | "unknown" {
      return db().transaction(() => {
        if (settle(db, coordinatorId, id, outcome)) {
          if (outcome.kind === "answered" && outcome.source.kind === "feed") insertEvent(db, coordinatorId, { kind: "decision-answered", decisionId: id }, outcome.at);
          return "settled";
        }
        const exists = decisionsOf(db, coordinatorId).some((decision) => decision.id === id);
        return exists ? "already-settled" : "unknown";
      })();
    },
  };
}

const eventRowSchema = z.object({ id: z.number().int(), at: z.number(), event: json(inboxEventSchema) });
const toEvent = (row: unknown): StoredEvent => eventRowSchema.parse(row);

const reminderRowIdSchema = z.number().int().transform((id) => reminderIdSchema.parse(`r${id}`));
const REMINDER_COLUMNS = "id, note, due_at AS dueAt, every_ms AS everyMs";
const reminderRowSchema = z.object({ id: reminderRowIdSchema, note: z.string(), dueAt: z.number(), everyMs: z.number().nullable() });
const toReminder = (row: unknown): Reminder => reminderRowSchema.parse(row);
