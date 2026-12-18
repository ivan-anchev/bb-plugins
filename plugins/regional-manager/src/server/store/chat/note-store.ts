// A chat's notes as the store keeps them: each message a manager wrote to the user with crew_reply,
// recorded as the reply of the work turn it was written in, with what it says and the images it
// shows; and each the plugin posts of the manager's words otherwise, a turn's fallback or a
// question's context; so the chat's rows can read it back when the user opens one (the chatNotes
// RPC). News waits here, unposted, until it is due (chat/reply/news.ts); a chat switched off drops
// what still waits (chat-store.ts dropChat). Deleted only with their manager (store.ts removeCoordinator).
import { z } from "zod";
import type { CopiedFile } from "../../../model/attachment.ts";
import { noteIdSchema, type News, type Note, type NoteId } from "../../../model/chat/note.ts";
import { parsedSubject, subjectText, type Subject } from "../../../model/chat/news/subject.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { insertFiles } from "../attachments-store.ts";
import type { Db } from "../rows.ts";
import type { Chat } from "./chat-store.ts";

/**
 * A note as it is kept: the chat it goes to, the work turn it was written in, by the seq of that
 * turn's turn/started, and the work thread's message to open on it (null: none yet; see
 * chat/reply-anchor.ts), with the images it shows, each copied in.
 */
type Kept = { note: Note; chat: Chat; workTurnSeq: number; anchorSeq: number | null; at: number; files: readonly CopiedFile[] };

export function noteStore(db: Db) {
  return {
    /**
     * Records the note as its work turn's reply, what it says, and its images, in one transaction:
     * any failed write leaves none of them, so a retry starts clean. Unless that work turn already
     * has a reply: then nothing is written. Whether it was. News is kept unposted: it waits.
     */
    recordNote({ note, chat, workTurnSeq, anchorSeq, at, files }: Kept): boolean {
      return db().transaction(() => {
        const { changes } = db()
          .prepare(
            `INSERT INTO chat_replies (coordinator_id, id, chat_thread_id, work_thread_id, work_turn_seq, anchor_seq, anchor_searched, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (work_thread_id, work_turn_seq) DO NOTHING`,
          )
          .run(chat.coordinatorId, note.id, chat.threadId, chat.workThreadId, workTurnSeq, anchorSeq, anchorSeq === null ? 0 : 1, at);
        if (changes === 0) return false;
        insertNote(db, note);
        insertFiles(db, note.coordinatorId, files);
        return true;
      })();
    },

    /** Whether the work turn at `workTurnSeq` of the work thread already has its one reply. */
    repliedIn(workThreadId: string, workTurnSeq: number): boolean {
      return db().prepare("SELECT 1 FROM chat_replies WHERE work_thread_id = ? AND work_turn_seq = ?").get(workThreadId, workTurnSeq) !== undefined;
    },

    /** Keeps notes no reply row stands for, a turn's fallbacks or a question's context, in one transaction: any failed write keeps none of them. Their images are kept already, with the question they came from, or are the work thread's own. */
    insertNotes(notes: readonly Note[]): void {
      db().transaction(() => notes.forEach((note) => insertNote(db, note)))();
    },

    /**
     * The notes kept under these ids, in the order they were kept; an id that names none is left out.
     * why that order: a batch's rows break a tie in time by it (news/batch.ts).
     */
    notes(ids: readonly NoteId[]): Note[] {
      if (ids.length === 0) return [];
      return db()
        .prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE id IN (${ids.map(() => "?").join(", ")}) ORDER BY rowid`)
        .all(...ids)
        .map((row) => noteRowSchema.parse(row));
    },

    /** The manager's news that waits to be posted, oldest first. */
    waitingNotes(id: CoordinatorId): News[] {
      return newsRows(db().prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE coordinator_id = ? AND urgency <> 'answer' AND posted_at IS NULL ORDER BY at, rowid`).all(id));
    },

    /** The manager's news posted after `at`, oldest first: what the user hasn't read when `at` is their last read. */
    newsSentSince(id: CoordinatorId, at: number): News[] {
      return newsRows(db().prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE coordinator_id = ? AND urgency <> 'answer' AND posted_at > ? ORDER BY at, rowid`).all(id, at));
    },

    /** The managers with news waiting: the chats' tick sends what is due of it. */
    managersWithNewsWaiting(): CoordinatorId[] {
      return db()
        .prepare("SELECT DISTINCT coordinator_id AS id FROM chat_notes WHERE urgency <> 'answer' AND posted_at IS NULL")
        .all()
        .map((row) => z.object({ id: coordinatorIdSchema }).parse(row).id);
    },

    /**
     * Marks the notes posted at `at`, then shows them with `show`, in one transaction: a mark that
     * fails shows nothing, and a show that throws undoes the mark, so either leaves them waiting for
     * the next delivery. why the mark first: bb draws every show as a new message, even under a key
     * it drew before, so a show whose mark then failed would show twice.
     */
    markPosted(ids: readonly NoteId[], at: number, show: () => void): void {
      db().transaction(() => {
        const mark = db().prepare("UPDATE chat_notes SET posted_at = ? WHERE id = ? AND posted_at IS NULL");
        for (const id of ids) mark.run(at, id);
        show();
      })();
    },
  };
}

function insertNote(db: Db, note: Note): void {
  const { id, coordinatorId, summary, visual, details } = note;
  const news = note.urgency === "answer" ? { at: null, unreadSummary: null, about: null } : { at: note.at, unreadSummary: note.unreadSummary, about: note.about === null ? null : subjectText(note.about) };
  db()
    .prepare("INSERT INTO chat_notes (id, coordinator_id, summary, visual, details, urgency, at, unread_summary, about) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, coordinatorId, summary, visual, details, note.urgency, news.at, news.unreadSummary, news.about);
}

const NOTE_COLUMNS = "id, coordinator_id AS coordinatorId, summary, visual, details, urgency, at, unread_summary AS unreadSummary, about";

/** A subject as kept: written as the manager's tool took it, so it reads back as it was. */
const subjectSchema = z.string().transform((about, context): Subject => {
  const subject = parsedSubject(about);
  if (!("refused" in subject)) return subject;
  context.addIssue({ code: "custom", message: subject.refused });
  return z.NEVER;
});

const writtenSchema = { id: noteIdSchema, coordinatorId: coordinatorIdSchema, summary: z.string(), visual: z.string().nullable(), details: z.string().nullable() };
const newsRowSchema = z.object({ ...writtenSchema, urgency: z.enum(["news", "now"]), at: z.number(), unreadSummary: z.string().nullable(), about: subjectSchema.nullable() });
const noteRowSchema = z.union([z.object({ ...writtenSchema, urgency: z.literal("answer") }), newsRowSchema]) satisfies z.ZodType<Note>;

const newsRows = (rows: readonly unknown[]): News[] => rows.map((row) => newsRowSchema.parse(row));
