// A regional manager's chat as the store keeps it: the ticket of a chat role on its coordinators row
// (null: no chat). The ticket binds the chat's thread through the same path as every role (spawn.ts),
// and its role names the desk the chat runs on, fixed as it is minted. And each reply the manager
// posted there, with the work turn it was written in; and the message of the user's bb refused for
// the work thread, which the chat's Continue sends, kept across a reload or a restart.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Refused } from "../../model/chat/chat-turn.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";
import { insertEvent } from "./inbox/inbox-store.ts";
import { insertTicket } from "./issue/agents-store.ts";
import { jsonOrNull, nullableJson, type Db } from "./rows.ts";

/** A manager's chat, bound: the thread the user talks in, the work thread the manager runs in, and the desk the chat runs on. */
export type Chat = z.infer<typeof chatSchema>;

/** A reply the manager posted in its chat: its id, which keys its message there, and the work turn it was written in (see migrations.ts chat_replies). */
type ChatReply = { id: string; chat: Chat; workTurnSeq: number; anchorSeq: number | null; at: number };

export function chatStore(db: Db) {
  /** The manager's chat ticket, and the thread it bound (null: none yet); null: the manager has no chat. */
  function chatOf(id: CoordinatorId): { ticket: string; threadId: string | null } | null {
    const row = db().prepare("SELECT c.chat_ticket AS ticket, r.thread_id AS threadId FROM coordinators c JOIN roles r ON r.ticket = c.chat_ticket WHERE c.id = ?").get(id);
    return row === undefined ? null : ticketRowSchema.parse(row);
  }

  return {
    chatOf,

    /** The manager's chat once its thread is bound; null: it has none, or none bound yet. */
    chat(id: CoordinatorId): Chat | null {
      const row = db()
        .prepare(
          `SELECT c.id AS coordinatorId, ch.thread_id AS threadId, r.thread_id AS workThreadId, json_extract(ch.role, '$.deskId') AS deskId
             FROM coordinators c JOIN roles r ON r.ticket = c.ticket JOIN roles ch ON ch.ticket = c.chat_ticket
            WHERE c.id = ? AND ch.thread_id IS NOT NULL AND r.thread_id IS NOT NULL`,
        )
        .get(id);
      return row === undefined ? null : chatSchema.parse(row);
    },

    /**
     * The manager's chat ticket, and the thread it bound (null: none yet): minted with its chat role
     * on `deskId` and set on its row when it has none. Together or not at all; a manager that has one
     * keeps it, and nothing is written. The manager hears of its chat only once the chat binds
     * (store.ts bindTicket): until then it has none.
     */
    ensureChatTicket(id: CoordinatorId, deskId: string, at: number): { ticket: string; threadId: string | null } {
      return db().transaction(() => {
        const existing = chatOf(id);
        if (existing !== null) return existing;
        const ticket = randomUUID();
        insertTicket(db, ticket, { kind: "chat", coordinatorId: id, deskId }, at);
        db().prepare("UPDATE coordinators SET chat_ticket = ? WHERE id = ?").run(ticket, id);
        return { ticket, threadId: null };
      })();
    },

    /**
     * The Chat switch, off: the manager has no chat from now on, and, if its chat had bound (when it
     * was told it had one), its chat-switched update says so, at `at`, and its refusal and Continue's request go. Together or not at all; a
     * manager with no chat is left as it is. Its chat roles stay, so an old chat's thread still
     * resolves to its manager, and the relay answers there that the chat is closed.
     */
    dropChat(id: CoordinatorId, at: number): void {
      db().transaction(() => {
        const dropped = chatOf(id);
        if (dropped === null) return;
        db().prepare("UPDATE coordinators SET chat_ticket = NULL, chat_refusal = NULL, chat_continues = NULL WHERE id = ?").run(id);
        if (dropped.threadId !== null) insertEvent(db, id, { kind: "chat-switched", on: false }, at);
      })();
    },

    /** The message of the user's bb refused for the manager's work thread that its chat's Continue sends; null: none stands, or one that doesn't read as a refusal. */
    chatRefusal(id: CoordinatorId): Refused | null {
      const row = z.object({ refusal: z.unknown() }).parse(db().prepare("SELECT chat_refusal AS refusal FROM coordinators WHERE id = ?").get(id));
      return nullableJson(refusedSchema).safeParse(row.refusal).data ?? null;
    },

    /** Keeps `refused` as the manager's chat's refusal; null: none stands. */
    keepChatRefusal(id: CoordinatorId, refused: Refused | null): void {
      db().prepare("UPDATE coordinators SET chat_refusal = ? WHERE id = ?").run(jsonOrNull(refused), id);
    },

    /** The chat request whose message the manager's chat's Continue stands for, in place of the one bb names; null: the one bb names. */
    chatContinues(id: CoordinatorId): string | null {
      return z.object({ request: z.string().min(1).nullable() }).parse(db().prepare("SELECT chat_continues AS request FROM coordinators WHERE id = ?").get(id)).request;
    },

    /** Keeps `request` as the one the manager's chat's Continue stands for; null: the one bb names. */
    keepChatContinues(id: CoordinatorId, request: string | null): void {
      db().prepare("UPDATE coordinators SET chat_continues = ? WHERE id = ?").run(request, id);
    },

    /** Every chat thread the manager has had, bound, its current one included: the switch off archives those still live. */
    chatThreadsOf(id: CoordinatorId): string[] {
      return db()
        .prepare("SELECT thread_id AS threadId FROM roles WHERE json_extract(role, '$.kind') = 'chat' AND json_extract(role, '$.coordinatorId') = ? AND thread_id IS NOT NULL ORDER BY rowid")
        .all(id)
        .map((row) => threadRowSchema.parse(row).threadId);
    },

    /** The work thread's replies whose anchor is still to search for, each with its work turn, oldest first. */
    unanchoredReplies(workThreadId: string): { id: string; workTurnSeq: number }[] {
      return db()
        .prepare("SELECT id, work_turn_seq AS workTurnSeq FROM chat_replies WHERE work_thread_id = ? AND NOT anchor_searched ORDER BY work_turn_seq")
        .all(workThreadId)
        .map((row) => z.object({ id: z.string(), workTurnSeq: z.number().int() }).parse(row));
    },

    /** Settles a reply's anchor: the work thread's message at `seq`; null, its turn ended and showed none, so it is never searched for again. */
    anchorReply(id: string, seq: number | null): void {
      db().prepare("UPDATE chat_replies SET anchor_seq = ?, anchor_searched = 1 WHERE id = ?").run(seq, id);
    },

    /** Records the reply, unless its work turn already has one: whether it did. */
    recordReply({ id, chat, workTurnSeq, anchorSeq, at }: ChatReply): boolean {
      const { changes } = db()
        .prepare(
          `INSERT INTO chat_replies (coordinator_id, id, chat_thread_id, work_thread_id, work_turn_seq, anchor_seq, anchor_searched, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (work_thread_id, work_turn_seq) DO NOTHING`,
        )
        .run(chat.coordinatorId, id, chat.threadId, chat.workThreadId, workTurnSeq, anchorSeq, anchorSeq === null ? 0 : 1, at);
      return changes === 1;
    },
  };
}

const chatSchema = z.object({ coordinatorId: coordinatorIdSchema, threadId: z.string().min(1), workThreadId: z.string().min(1), deskId: z.string().min(1) });
const threadRowSchema = z.object({ threadId: z.string().min(1) });
const ticketRowSchema = z.object({ ticket: z.string(), threadId: z.string().nullable() });
const refusedSchema = z.object({ reason: z.string(), request: z.string().min(1) }) satisfies z.ZodType<Refused>;

