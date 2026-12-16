// What the plugin tells a regional manager, and what it waits on the user for: events and the
// doorbells that announce them, the reminders it set itself, and the decisions it put to the user.
import { z } from "zod";
import type { CopiedFile } from "../../../model/attachment.ts";
import type { Decision, DecisionId, NewDecision, Outcome } from "../../../model/decision.ts";
import { inboxEventSchema, type InboxEvent, type StoredEvent } from "../../../model/inbox/inbox-event.ts";
import { ownTreeEventAfter, type OwnTreeEvent } from "../../../model/inbox/own-tree.ts";
import { issueIdSchema, type IssueId } from "../../../model/issue/issue.ts";
import { unblockedSince } from "../../../model/issue/relations.ts";
import type { IssueView } from "../../../model/issue/status.ts";
import { nextDue, reminderIdSchema, type Reminder, type ReminderId } from "../../../model/reminder.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { insertFiles } from "../attachments-store.ts";
import { knownCloses, rememberCloses } from "../issue/issues-store.ts";
import { json, type Db } from "../rows.ts";
import { decisionOf, decisionsOf, insertDecision, settle } from "./decision-rows.ts";

/** Records something to tell the regional manager, neither announced nor read yet. Call inside the transaction that records what it tells. */
export function insertEvent(db: Db, coordinatorId: CoordinatorId, event: InboxEvent, at: number): void {
  db().prepare("INSERT INTO events (coordinator_id, event, at) VALUES (?, ?, ?)").run(coordinatorId, JSON.stringify(event), at);
}

export function inboxStore(db: Db) {
  /** The latest event about the regional manager's own working tree, with when it was recorded; null when none was. */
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
    // why throw: the clause picks only these kinds.
    if (event.kind !== "coordinator-edited-files" && event.kind !== "coordinator-tree-clean") throw new Error(`The event ${event.kind} is not about the working tree`);
    return { at, event };
  }

  return {
    insertEvent: (coordinatorId: CoordinatorId, event: InboxEvent, at: number): void => insertEvent(db, coordinatorId, event, at),

    lastOwnTreeEvent,

    /** Every event naming the issue, in the order recorded. */
    eventsOfIssue(coordinatorId: CoordinatorId, issueId: IssueId): StoredEvent[] {
      return db()
        .prepare("SELECT id, at, event FROM events WHERE coordinator_id = ? AND json_extract(event, '$.issueId') = ? ORDER BY id")
        .all(coordinatorId, issueId)
        .map(toEvent);
    },

    /**
     * Records what a read of `fileCount` changed files in the regional manager's own working tree
     * says that its latest such event doesn't (see ownTreeEventAfter), deciding from that event in
     * the same transaction. Returns whether it recorded one.
     */
    recordOwnTree(coordinatorId: CoordinatorId, fileCount: number, at: number): boolean {
      return db().transaction(() => {
        const event = ownTreeEventAfter(lastOwnTreeEvent(coordinatorId)?.event ?? null, fileCount);
        if (event !== null) insertEvent(db, coordinatorId, event, at);
        return event !== null;
      })();
    },

    /**
     * Records an `unblocked` event for each issue that every issue as viewed now (`views`, read whole)
     * says was unblocked since the closes the regional manager knows of its relations, and remembers
     * the closes it learned on those relations, deciding from what it knew in the same transaction
     * (see unblockedSince). Returns whether it recorded one.
     */
    recordUnblocked(coordinatorId: CoordinatorId, views: readonly IssueView[], at: number): boolean {
      return db().transaction(() => {
        const { unblocked, learned } = unblockedSince(knownCloses(db, coordinatorId), views);
        rememberCloses(db, coordinatorId, learned);
        for (const unblocking of unblocked) insertEvent(db, coordinatorId, { kind: "unblocked", ...unblocking }, at);
        return unblocked.length > 0;
      })();
    },

    /** The events no doorbell has announced and no catch-up has returned, in the order recorded. */
    unannounced(coordinatorId: CoordinatorId): StoredEvent[] {
      return db().prepare("SELECT id, at, event FROM events WHERE coordinator_id = ? AND announced_at IS NULL AND read_at IS NULL ORDER BY id").all(coordinatorId).map(toEvent);
    },

    /** Every regional manager with an event to announce. */
    coordinatorsToRing(): CoordinatorId[] {
      return db()
        .prepare("SELECT DISTINCT coordinator_id AS id FROM events WHERE announced_at IS NULL AND read_at IS NULL")
        .all()
        .map((row) => z.object({ id: coordinatorIdSchema }).parse(row).id);
    },

    /** Marks the events announced by a doorbell, naming it when bb queued it rather than sending it (null: sent), and keeps a queued one, together. */
    announce(coordinatorId: CoordinatorId, eventIds: readonly number[], queuedMessageId: string | null, at: number): void {
      db().transaction(() => {
        const mark = db().prepare("UPDATE events SET announced_at = ?, doorbell = ? WHERE id = ?");
        for (const eventId of eventIds) mark.run(at, queuedMessageId, eventId);
        if (queuedMessageId !== null) db().prepare("INSERT INTO doorbells (coordinator_id, queued_message_id) VALUES (?, ?)").run(coordinatorId, queuedMessageId);
      })();
    },

    /** Every unread event, in the order recorded; nothing is marked read (markRead). */
    unread(coordinatorId: CoordinatorId): StoredEvent[] {
      return db().prepare("SELECT id, at, event FROM events WHERE coordinator_id = ? AND read_at IS NULL ORDER BY id").all(coordinatorId).map(toEvent);
    },

    /** Marks these events of the regional manager read at `at`, together; one already read keeps its time. */
    markRead(coordinatorId: CoordinatorId, eventIds: readonly number[], at: number): void {
      db().transaction(() => {
        const mark = db().prepare("UPDATE events SET read_at = ? WHERE coordinator_id = ? AND id = ? AND read_at IS NULL");
        for (const eventId of eventIds) mark.run(at, coordinatorId, eventId);
      })();
    },

    /** Whether the regional manager's queued doorbell with this message id announced an event that is still unread. */
    announcesUnread(coordinatorId: CoordinatorId, queuedMessageId: string): boolean {
      return db().prepare("SELECT 1 FROM events WHERE coordinator_id = ? AND read_at IS NULL AND doorbell = ? LIMIT 1").get(coordinatorId, queuedMessageId) !== undefined;
    },

    /** The queued doorbell of a regional manager, or null when none is waiting. */
    doorbell(coordinatorId: CoordinatorId): string | null {
      const row = db().prepare("SELECT queued_message_id AS id FROM doorbells WHERE coordinator_id = ?").get(coordinatorId);
      return row === undefined ? null : z.object({ id: z.string() }).parse(row).id;
    },

    /** Every queued doorbell, with the work thread it waits in. */
    doorbells(): { coordinatorId: CoordinatorId; workThreadId: string; queuedMessageId: string }[] {
      return db()
        .prepare(
          `SELECT d.coordinator_id AS coordinatorId, r.thread_id AS workThreadId, d.queued_message_id AS queuedMessageId
             FROM doorbells d JOIN coordinators c ON c.id = d.coordinator_id JOIN roles r ON r.ticket = c.ticket`,
        )
        .all()
        .map((row) => z.object({ coordinatorId: coordinatorIdSchema, workThreadId: z.string(), queuedMessageId: z.string() }).parse(row));
    },

    /** Forgets the queued doorbell with this message id, and returns whose it was (null: no doorbell has it). */
    clearDoorbell(queuedMessageId: string): CoordinatorId | null {
      const row = db().prepare("DELETE FROM doorbells WHERE queued_message_id = ? RETURNING coordinator_id AS id").get(queuedMessageId);
      return row === undefined ? null : z.object({ id: coordinatorIdSchema }).parse(row).id;
    },

    /** Forgets a doorbell that never reached its thread, and makes every unread event of its regional manager unannounced again, together, so the next doorbell names them. */
    reopenDoorbell(queuedMessageId: string): void {
      db().transaction(() => {
        const row = db().prepare("DELETE FROM doorbells WHERE queued_message_id = ? RETURNING coordinator_id AS id").get(queuedMessageId);
        if (row === undefined) return;
        const { id } = z.object({ id: coordinatorIdSchema }).parse(row);
        db().prepare("UPDATE events SET announced_at = NULL, doorbell = NULL WHERE coordinator_id = ? AND read_at IS NULL").run(id);
      })();
    },

    /** Sets a reminder for the regional manager, and returns it with its id. */
    insertReminder(coordinatorId: CoordinatorId, { note, dueAt, everyMs }: Omit<Reminder, "id">): Reminder {
      const row = db().prepare(`INSERT INTO reminders (coordinator_id, note, due_at, every_ms) VALUES (?, ?, ?, ?) RETURNING ${REMINDER_COLUMNS}`).get(coordinatorId, note, dueAt, everyMs);
      return toReminder(row);
    },

    /** The regional manager's reminders, soonest due first. */
    reminders(coordinatorId: CoordinatorId): Reminder[] {
      return db().prepare(`SELECT ${REMINDER_COLUMNS} FROM reminders WHERE coordinator_id = ? ORDER BY due_at, id`).all(coordinatorId).map(toReminder);
    },

    /** Cancels one of the regional manager's reminders, and returns it (null: it has none by that id). */
    cancelReminder(coordinatorId: CoordinatorId, id: ReminderId): Reminder | null {
      const row = db().prepare(`DELETE FROM reminders WHERE id = ? AND coordinator_id = ? RETURNING ${REMINDER_COLUMNS}`).get(rowIdOf(id), coordinatorId);
      return row === undefined ? null : toReminder(row);
    },

    /** Every reminder due at `now`, with its regional manager and that manager's work thread. */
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

    /**
     * Records a `reminder` event for a reminder still due at `now`, and removes a one-off or moves a
     * repeating one to its next time after now, together. One cancelled or already recorded since
     * it was read records nothing.
     */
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

    /** Puts the regional manager's question to the user, flagging `issueId` Needs you until answered, and returns it with its id. */
    /** Puts the regional manager's question to the user, with the bytes of the images its Markdown shows (question-images.ts), in one transaction. */
    insertDecision: (coordinatorId: CoordinatorId, asked: Omit<NewDecision, "cap">, images: readonly CopiedFile[], at: number): Decision =>
      db().transaction(() => {
        insertFiles(db, coordinatorId, images);
        return insertDecision(db, coordinatorId, { ...asked, cap: null }, at);
      })(),

    /** A decision by its id, settled or not; null when there is none. */
    decision: (id: DecisionId): Decision | null => decisionOf(db, id),

    /** Every decision the regional manager put to the user, in the order it asked them. */
    decisions: (coordinatorId: CoordinatorId): Decision[] => decisionsOf(db, coordinatorId),

    /**
     * Settles one of the regional manager's decisions as `outcome`: an answer given in its card is
     * recorded for the manager in the same transaction, to wake it, while one it recorded from
     * elsewhere, or its own withdrawal, tells it nothing, as it did that itself. Or says why it didn't:
     * it has no decision by that id, or that one was settled.
     */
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

/** A reminder's row id is its number: `r7` is row 7. */
const reminderRowIdSchema = z.number().int().transform((id) => reminderIdSchema.parse(`r${id}`));
const rowIdOf = (id: ReminderId): number => Number(id.slice(1));
const REMINDER_COLUMNS = "id, note, due_at AS dueAt, every_ms AS everyMs";
const reminderRowSchema = z.object({ id: reminderRowIdSchema, note: z.string(), dueAt: z.number(), everyMs: z.number().nullable() });
const toReminder = (row: unknown): Reminder => reminderRowSchema.parse(row);
