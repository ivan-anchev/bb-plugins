// A chat's notes as the store keeps them: each message a manager wrote to the user with crew_reply,
// recorded as the reply of the work turn it was written in, with what it says and the images it
// shows; and each the plugin posts of the manager's words otherwise, a turn's fallback or a
// question's context; so the chat's rows can read it back when the user opens one (the chatNotes
// RPC), each with where the work thread opens on it, Show in work thread's target. News waits here,
// unposted, only while a turn holds it (chat/reply/news.ts), and once posted names the message it
// is in, which one that joins an unread news message later shares; a chat switched off drops what
// still waits (chat-store.ts dropChat). Deleted only with their manager (store.ts removeCoordinator).
import { z } from "zod";
import type { CopiedFile } from "../../../model/attachment.ts";
import type { Decision, DecisionId } from "../../../model/decision.ts";
import { noteIdSchema, type News, type Note, type NoteId } from "../../../model/chat/note.ts";
import { parsedSubject, subjectText, type IssueSubject, type Subject } from "../../../model/chat/news/subject.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { insertFiles } from "../attachments-store.ts";
import { decisionRowId, decisionRowIdSchema, dropPointersOf, managersOwingPointers, owedPointersOf } from "../inbox/decision-rows.ts";
import type { Db } from "../rows.ts";
import type { Chat } from "./chat-store.ts";

/**
 * A note with where the work thread opens on it: the seq of a message the work thread shows, of the
 * work turn that wrote it; null: none, as for a question's context, or none yet (chat/reply-anchor.ts).
 */
export type Anchored = { note: Note; anchorSeq: number | null };

/** A reply as it is kept: the chat it goes to, the work turn it was written in, by the seq of that turn's turn/started, and the images it shows, each copied in. */
type Kept = Anchored & { chat: Chat; workTurnSeq: number; at: number; files: readonly CopiedFile[] };

export function noteStore(db: Db) {
  return {
    /**
     * Records the note as its work turn's reply, what it says, and its images, in one transaction:
     * any failed write leaves none of them, so a retry starts clean. Unless that work turn already
     * has a reply: then nothing is written. Whether it was. News is kept unposted: it waits.
     */
    recordNote(kept: Kept): boolean {
      return db().transaction(() => recorded(db, kept))();
    },

    /**
     * Records the answer as its work turn's reply, as recordNote does, marks `carried`, the waiting
     * news it goes out with, posted at its time, then shows it with `show`, in one transaction: a
     * write that fails shows nothing, and a show that throws undoes every write, so either leaves the
     * reply unrecorded and the news waiting, and the manager's retry posts both. Unless that work turn
     * already has a reply: then nothing is written or shown. Whether it was.
     */
    recordAnswer(kept: Kept, carried: readonly News[], show: () => void): boolean {
      return db().transaction(() => {
        if (!recorded(db, kept)) return false;
        stampPosted(db, carried, { at: kept.at, message: kept.note.id });
        show();
        return true;
      })();
    },

    /** Keeps notes no reply row stands for, a turn's fallbacks or a question's context, each with its anchor, in one transaction: any failed write keeps none of them. Their images are kept already, with the question they came from, or are the work thread's own. */
    insertNotes(notes: readonly Anchored[]): void {
      db().transaction(() => notes.forEach(({ note, anchorSeq }) => insertNote(db, note, { anchorSeq, posted: null })))();
    },

    /** The work thread's replies whose anchor is still to search for, each with its work turn, oldest first. */
    unanchoredReplies(workThreadId: string): { id: string; workTurnSeq: number }[] {
      return db()
        .prepare("SELECT id, work_turn_seq AS workTurnSeq FROM chat_replies WHERE work_thread_id = ? AND NOT anchor_searched ORDER BY work_turn_seq")
        .all(workThreadId)
        .map((row) => z.object({ id: z.string(), workTurnSeq: z.number().int() }).parse(row));
    },

    /**
     * Settles a reply's anchor: its note opens the work thread at the message at `seq`; null, its turn
     * ended and showed none, so it is never searched for again. Both writes or neither: a failed one
     * leaves the reply to search for, so the next turn's end anchors it.
     */
    anchorReply(id: string, seq: number | null): void {
      db().transaction(() => {
        db().prepare("UPDATE chat_notes SET anchor_seq = ? WHERE id = ?").run(seq, id);
        db().prepare("UPDATE chat_replies SET anchor_searched = 1 WHERE id = ?").run(id);
      })();
    },

    /** The note the message holding note `id` is kept under, whose id its directive names: itself while it waits, or for an answer. */
    messageOf(id: string): string {
      return z.string().nullable().parse(db().prepare("SELECT message_id FROM chat_notes WHERE id = ?").pluck().get(id) ?? null) ?? id;
    },

    /** Where the work thread opens on each of these notes that has an anchor, by its id. */
    anchorsOf(ids: readonly NoteId[]): ReadonlyMap<NoteId, number> {
      if (ids.length === 0) return new Map();
      const rows = db()
        .prepare(`SELECT id, anchor_seq AS anchorSeq FROM chat_notes WHERE anchor_seq IS NOT NULL AND id IN (${ids.map(() => "?").join(", ")})`)
        .all(...ids)
        .map((row) => z.object({ id: noteIdSchema, anchorSeq: z.number().int() }).parse(row));
      return new Map(rows.map(({ id, anchorSeq }) => [id, anchorSeq]));
    },

    /**
     * The notes of the messages that name these ids, in the order they were kept: those kept under
     * the ids, and the news that joined their message since it was posted (joinMessage); an id that
     * names none is left out. why that order: a batch's rows break a tie in time by it (news/batch.ts).
     */
    notes(ids: readonly NoteId[]): Note[] {
      if (ids.length === 0) return [];
      const named = ids.map(() => "?").join(", ");
      return db()
        .prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE id IN (${named}) OR message_id IN (${named}) ORDER BY rowid`)
        .all(...ids, ...ids)
        .map((row) => noteRowSchema.parse(row));
    },

    /**
     * The message of the manager's plain news that names these ids: the note it is kept under, and
     * when it was posted; null when they name an answer, a now note or a pointer, which each keep a
     * message of their own, nothing of the manager's, or news from before messages were kept
     * (message_id null). Only such a message takes rows that join it.
     */
    plainNewsMessage(id: CoordinatorId, ids: readonly NoteId[]): { id: NoteId; postedAt: number } | null {
      if (ids.length === 0) return null;
      // why every id counted: an answer, or news from before, has no message_id, and makes it no message of plain news.
      const row = db()
        .prepare(
          `SELECT message, postedAt FROM (
             SELECT MIN(message_id) AS message, MIN(posted_at) AS postedAt, COUNT(*) AS named,
                    COUNT(CASE WHEN urgency = 'news' THEN message_id END) AS kept, COUNT(DISTINCT message_id) AS messages
               FROM chat_notes WHERE coordinator_id = ? AND id IN (${ids.map(() => "?").join(", ")}))
           WHERE named > 0 AND kept = named AND messages = 1`,
        )
        .get(id, ...ids);
      return row === undefined ? null : z.object({ message: noteIdSchema, postedAt: z.number() }).transform(({ message, postedAt }) => ({ id: message, postedAt })).parse(row);
    },

    /** The manager's news that waits to be posted, oldest first. */
    waitingNotes(id: CoordinatorId): News[] {
      return newsRows(db().prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE coordinator_id = ? AND urgency <> 'answer' AND posted_at IS NULL ORDER BY at, rowid`).all(id));
    },

    /** The manager's news posted after `at`, oldest first: what the user hasn't read when `at` is their last read. */
    newsSentSince(id: CoordinatorId, at: number): News[] {
      return newsRows(db().prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE coordinator_id = ? AND urgency <> 'answer' AND posted_at > ? ORDER BY at, rowid`).all(id, at));
    },

    /** The questions on the manager's issues its chat owes a line pointing to, in the order asked (decision-rows.ts owedPointersOf). */
    owedPointers: (id: CoordinatorId): (Decision & { issueId: IssueId })[] => owedPointersOf(db, id),

    /** Takes back the pointers the manager's chat owed to these questions at a cap, which lapsed first (decision-rows.ts dropPointersOf). */
    dropPointers: (id: CoordinatorId, ids: readonly DecisionId[]): void => dropPointersOf(db, id, ids),

    /** The managers with news waiting, or a question their chat owes a pointer to: the chats' tick sends what is due of it. */
    managersWithNewsWaiting(): CoordinatorId[] {
      const waiting = db()
        .prepare("SELECT DISTINCT coordinator_id AS id FROM chat_notes WHERE urgency <> 'answer' AND posted_at IS NULL")
        .all()
        .map((row) => z.object({ id: coordinatorIdSchema }).parse(row).id);
      return [...new Set([...waiting, ...managersOwingPointers(db)])];
    },

    /**
     * Marks the notes posted at `at` in the message kept under `message`, keeping each pointer among
     * them (news/pointer.ts) as it is posted, then shows them with `show`, in one transaction: a write that fails shows nothing, and a
     * show that throws undoes every write, so either leaves them waiting for the next delivery. why
     * the writes first: bb draws every show as a new message, even under a key it drew before, so a
     * show whose writes then failed would show twice. why a pointer is kept only now: until it goes
     * out, its question's open state is what says it is owed, so one settled first is never posted.
     */
    markPosted(notes: readonly News[], posted: Posted, show: () => void): void {
      db().transaction(() => {
        stampPosted(db, notes, posted);
        show();
      })();
    },

    /**
     * Marks the notes posted at `at` as rows of the news message kept under `message`, in one
     * transaction: a write that fails marks none, so they wait for the next delivery, which joins or
     * posts them whole. The manager's plain news only: a pointer is kept only as it leads a message.
     */
    joinMessage(notes: readonly News[], posted: Posted): void {
      db().transaction(() => stampPosted(db, notes, posted))();
    },
  };
}

/** The note as its work turn's reply, unposted, with its images; false, and nothing written, when that turn has a reply already. */
function recorded(db: Db, { note, chat, workTurnSeq, anchorSeq, at, files }: Kept): boolean {
  const { changes } = db()
    .prepare(
      `INSERT INTO chat_replies (coordinator_id, id, chat_thread_id, work_thread_id, work_turn_seq, anchor_searched, at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (work_thread_id, work_turn_seq) DO NOTHING`,
    )
    .run(chat.coordinatorId, note.id, chat.threadId, chat.workThreadId, workTurnSeq, anchorSeq === null ? 0 : 1, at);
  if (changes === 0) return false;
  insertNote(db, note, { anchorSeq, posted: null });
  insertFiles(db, note.coordinatorId, files);
  return true;
}

/** When news went out, and the note its message is kept under. */
type Posted = { at: number; message: NoteId };

/** Marks the notes posted as `posted` says, keeping each pointer among them as it is posted. */
function stampPosted(db: Db, notes: readonly News[], posted: Posted): void {
  const mark = db().prepare("UPDATE chat_notes SET posted_at = ?, message_id = ? WHERE id = ? AND posted_at IS NULL");
  for (const note of notes) {
    if (note.asks === null) mark.run(posted.at, posted.message, note.id);
    else insertNote(db, note, { anchorSeq: null, posted });
  }
}

/** Keeps a note opening the work thread at `anchorSeq` (null: nowhere), unposted; a pointer, as `posted` says (null: unposted). */
function insertNote(db: Db, note: Note, { anchorSeq, posted }: { anchorSeq: number | null; posted: Posted | null }): void {
  const { id, coordinatorId, summary, visual, details } = note;
  const news =
    note.urgency === "answer"
      ? { at: null, about: null, asks: null }
      : { at: note.at, about: note.about === null ? null : subjectText(note.about), asks: note.asks === null ? null : decisionRowId(note.asks) };
  db()
    .prepare("INSERT INTO chat_notes (id, coordinator_id, summary, visual, details, urgency, at, about, decision_id, posted_at, message_id, anchor_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, coordinatorId, summary, visual, details, note.urgency, news.at, news.about, news.asks, posted?.at ?? null, posted?.message ?? null, anchorSeq);
}

const NOTE_COLUMNS = "id, coordinator_id AS coordinatorId, summary, visual, details, urgency, at, about, decision_id AS asks";

/** A subject as kept: written as the manager's tool took it, so it reads back as it was. */
const subjectSchema = z.string().transform((about, context): Subject => {
  const subject = parsedSubject(about);
  if (!("refused" in subject)) return subject;
  context.addIssue({ code: "custom", message: subject.refused });
  return z.NEVER;
});

const writtenSchema = { id: noteIdSchema, coordinatorId: coordinatorIdSchema, summary: z.string(), visual: z.string().nullable(), details: z.string().nullable() };
const managersNewsSchema = z.object({ ...writtenSchema, urgency: z.enum(["news", "now"]), at: z.number(), about: subjectSchema.nullable(), asks: z.null() });
const pointerSchema = z.object({
  ...writtenSchema,
  urgency: z.literal("now"),
  at: z.number(),
  about: subjectSchema.transform((subject, context): IssueSubject => {
    if (subject.kind === "issue") return subject;
    context.addIssue({ code: "custom", message: "A pointer is about an issue." });
    return z.NEVER;
  }),
  asks: decisionRowIdSchema,
});
const newsRowSchema = z.union([managersNewsSchema, pointerSchema]) satisfies z.ZodType<News>;
const noteRowSchema = z.union([z.object({ ...writtenSchema, urgency: z.literal("answer") }), newsRowSchema]) satisfies z.ZodType<Note>;

const newsRows = (rows: readonly unknown[]): News[] => rows.map((row) => newsRowSchema.parse(row));
