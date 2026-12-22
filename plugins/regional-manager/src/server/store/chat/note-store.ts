import { z } from "zod";
import type { CopiedFile } from "../../../model/attachment.ts";
import type { Decision, DecisionId } from "../../../model/decision.ts";
import { noteIdSchema, type News, type Note, type NoteId } from "../../../model/chat/note.ts";
import { parsedSubject, subjectText, type IssueSubject } from "../../../model/chat/news/subject.ts";
import type { IssueId } from "../../../model/issue/issue.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { insertFiles } from "../attachments-store.ts";
import { decisionRowId, decisionRowIdSchema, dropPointersOf, managersOwingPointers, owedPointersOf } from "../inbox/decision-rows.ts";
import type { Db } from "../rows.ts";
import type { Chat } from "./chat-store.ts";

export type Anchored = { note: Note; anchorSeq: number | null };

type Kept = Anchored & { chat: Chat; workTurnSeq: number; at: number; files: readonly CopiedFile[] };

export function noteStore(db: Db) {
  return {
    recordNote(kept: Kept): boolean {
      return db().transaction(() => recorded(db, kept))();
    },

    recordAnswer(kept: Kept, show: () => void): boolean {
      return db().transaction(() => {
        if (!recorded(db, kept)) return false;
        show();
        return true;
      })();
    },

    insertNotes(notes: readonly Anchored[]): void {
      db().transaction(() => notes.forEach(({ note, anchorSeq }) => insertNote(db, note, { anchorSeq, posted: null })))();
    },

    unanchoredReplies(workThreadId: string): { id: string; workTurnSeq: number }[] {
      return db()
        .prepare("SELECT id, work_turn_seq AS workTurnSeq FROM chat_replies WHERE work_thread_id = ? AND NOT anchor_searched ORDER BY work_turn_seq")
        .all(workThreadId)
        .map((row) => z.object({ id: z.string(), workTurnSeq: z.number().int() }).parse(row));
    },

    anchorReply(id: string, seq: number | null): void {
      db().transaction(() => {
        db().prepare("UPDATE chat_notes SET anchor_seq = ? WHERE id = ?").run(seq, id);
        db().prepare("UPDATE chat_replies SET anchor_searched = 1 WHERE id = ?").run(id);
      })();
    },

    messageOf(id: string): string {
      return z.string().nullable().parse(db().prepare("SELECT message_id FROM chat_notes WHERE id = ?").pluck().get(id) ?? null) ?? id;
    },

    anchorsOf(ids: readonly NoteId[]): ReadonlyMap<NoteId, number> {
      if (ids.length === 0) return new Map();
      const rows = db()
        .prepare(`SELECT id, anchor_seq AS anchorSeq FROM chat_notes WHERE anchor_seq IS NOT NULL AND id IN (${ids.map(() => "?").join(", ")})`)
        .all(...ids)
        .map((row) => z.object({ id: noteIdSchema, anchorSeq: z.number().int() }).parse(row));
      return new Map(rows.map(({ id, anchorSeq }) => [id, anchorSeq]));
    },

    notes(ids: readonly NoteId[]): Note[] {
      if (ids.length === 0) return [];
      const named = ids.map(() => "?").join(", ");
      return db()
        .prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE id IN (${named}) OR message_id IN (${named}) ORDER BY rowid`)
        .all(...ids, ...ids)
        .map((row) => noteRowSchema.parse(row));
    },

    waitingNotes(id: CoordinatorId): News[] {
      return newsRows(db().prepare(`SELECT ${NOTE_COLUMNS} FROM chat_notes WHERE coordinator_id = ? AND urgency <> 'answer' AND posted_at IS NULL ORDER BY at, rowid`).all(id));
    },

    owedPointers: (id: CoordinatorId): (Decision & { issueId: IssueId })[] => owedPointersOf(db, id),

    dropPointers: (id: CoordinatorId, ids: readonly DecisionId[]): void => dropPointersOf(db, id, ids),

    managersWithNewsWaiting(): CoordinatorId[] {
      const waiting = db()
        .prepare("SELECT DISTINCT coordinator_id AS id FROM chat_notes WHERE urgency <> 'answer' AND posted_at IS NULL")
        .all()
        .map((row) => z.object({ id: coordinatorIdSchema }).parse(row).id);
      return [...new Set([...waiting, ...managersOwingPointers(db)])];
    },

    markPosted(note: News, at: number, show: () => void): void {
      db().transaction(() => {
        const posted = { at, message: note.id };
        if (note.asks === null) db().prepare("UPDATE chat_notes SET posted_at = ?, message_id = ? WHERE id = ? AND posted_at IS NULL").run(posted.at, posted.message, note.id);
        else insertNote(db, note, { anchorSeq: null, posted });
        show();
      })();
    },
  };
}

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

type Posted = { at: number; message: NoteId };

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

const subjectSchema = z.string().transform(parsedSubject);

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
