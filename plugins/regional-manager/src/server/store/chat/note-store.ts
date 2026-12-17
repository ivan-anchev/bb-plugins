// A chat's notes as the store keeps them: each message a manager wrote to the user with crew_reply,
// recorded as the reply of the work turn it was written in, with what it says and the images it
// shows; and each the plugin posts of the manager's words otherwise, a turn's fallback or a
// question's context; so the chat's Details row can read it back when the user opens it (the
// chatNotes RPC).
// Deleted only with their manager (store.ts removeCoordinator).
import { z } from "zod";
import type { CopiedFile } from "../../../model/attachment.ts";
import { noteIdSchema, type Note, type NoteId } from "../../../model/chat/note.ts";
import { coordinatorIdSchema } from "../../../model/role.ts";
import { insertFiles } from "../attachments-store.ts";
import type { Db } from "../rows.ts";
import type { Chat } from "./chat-store.ts";

/**
 * A note as it is posted: the chat it goes to, the work turn it was written in, by the seq of that
 * turn's turn/started, and the work thread's message to open on it (null: none yet; see
 * chat/reply-anchor.ts), with the images it shows, each copied in.
 */
type Posted = { note: Note; chat: Chat; workTurnSeq: number; anchorSeq: number | null; at: number; files: readonly CopiedFile[] };

export function noteStore(db: Db) {
  return {
    /**
     * Records the note as its work turn's reply, what it says, and its images, in one transaction:
     * any failed write leaves none of them, so a retry starts clean. Unless that work turn already
     * has a reply: then nothing is written. Whether it was.
     */
    recordNote({ note, chat, workTurnSeq, anchorSeq, at, files }: Posted): boolean {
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

    /** Keeps notes no reply row stands for, a turn's fallbacks or a question's context, in one transaction: any failed write keeps none of them. Their images are kept already, with the question they came from, or are the work thread's own. */
    insertNotes(notes: readonly Note[]): void {
      db().transaction(() => notes.forEach((note) => insertNote(db, note)))();
    },

    /** The notes kept under these ids, in the order asked; an id that names none is left out. */
    notes(ids: readonly NoteId[]): Note[] {
      if (ids.length === 0) return [];
      const rows = db()
        .prepare(`SELECT id, coordinator_id AS coordinatorId, summary, visual, details FROM chat_notes WHERE id IN (${ids.map(() => "?").join(", ")})`)
        .all(...ids)
        .map((row) => noteRowSchema.parse(row));
      return ids.flatMap((id) => rows.filter((row) => row.id === id));
    },
  };
}

function insertNote(db: Db, { id, coordinatorId, summary, visual, details }: Note): void {
  db().prepare("INSERT INTO chat_notes (id, coordinator_id, summary, visual, details) VALUES (?, ?, ?, ?, ?)").run(id, coordinatorId, summary, visual, details);
}

const noteRowSchema = z.object({ id: noteIdSchema, coordinatorId: coordinatorIdSchema, summary: z.string(), visual: z.string().nullable(), details: z.string().nullable() }) satisfies z.ZodType<Note>;
