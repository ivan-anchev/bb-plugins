// A regional manager's chat as the store keeps it: the ticket of a chat role on its coordinators row
// (null: no chat). The ticket binds the chat's thread through the same path as every role (spawn.ts),
// and its role names the desk the chat runs on, fixed as it is minted. A manager started in a chat
// keeps the composer's choices its work thread is spawned on once the chat passes on its first message. And where the work thread opens
// on each reply the manager posted there (note-store.ts records them); and whether its last turn failed on a message
// of the user's bb refused for the work thread, kept across a reload or a restart for Continue.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Refused } from "../../../model/chat/chat-turn.ts";
import { startChoicesSchema, type StartChoices } from "../../../contract.ts";
import type { IssueKey } from "../../../model/issue/key/issue-key.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { insertEvent } from "../inbox/inbox-store.ts";
import { insertTicket } from "../issue/agents-store.ts";
import { jsonOrNull, nullableJson, type Db } from "../rows.ts";

/** A manager's chat, bound: the thread the user talks in, the work thread the manager runs in, and the desk the chat runs on. */
export type Chat = z.infer<typeof chatSchema>;

/** A manager's chat as its ticket stands: the ticket, the thread it bound (null: none yet), and the desk it runs on. */
type ChatTicket = { ticket: string; threadId: string | null; deskId: string };

export function chatStore(db: Db) {
  /** The manager's chat ticket, the thread it bound (null: none yet), and its desk; null: the manager has no chat. */
  function chatOf(id: CoordinatorId): ChatTicket | null {
    const row = db()
      .prepare("SELECT c.chat_ticket AS ticket, r.thread_id AS threadId, json_extract(r.role, '$.deskId') AS deskId FROM coordinators c JOIN roles r ON r.ticket = c.chat_ticket WHERE c.id = ?")
      .get(id);
    return row === undefined ? null : ticketRowSchema.parse(row);
  }

  /**
   * The manager's chat ticket on `deskId`: minted with its chat role and set on its row when it has
   * none, or has one no thread bound on another desk, which it replaces, as when a start whose chat
   * spawn answered nothing is sent again on another provider. A ticket that is bound, or on this
   * desk, is kept. Call inside a transaction.
   */
  function ensureTicket(id: CoordinatorId, deskId: string, at: number): ChatTicket {
    const existing = chatOf(id);
    if (existing !== null && (existing.threadId !== null || existing.deskId === deskId)) return existing;
    if (existing !== null) dropUnbound(id, existing.ticket);
    const ticket = randomUUID();
    insertTicket(db, ticket, { kind: "chat", coordinatorId: id, deskId }, at);
    db().prepare("UPDATE coordinators SET chat_ticket = ? WHERE id = ?").run(ticket, id);
    return { ticket, threadId: null, deskId };
  }

  /** Takes back the manager's chat ticket no thread bound, with any start's choices kept for its work thread. Call inside a transaction. */
  function dropUnbound(id: CoordinatorId, ticket: string): void {
    db().prepare("UPDATE coordinators SET chat_ticket = NULL, start_choices = NULL WHERE id = ?").run(id);
    db().prepare("DELETE FROM roles WHERE ticket = ?").run(ticket);
  }

  return {
    chatOf,

    /** Whether the manager reaches the user through a chat: its chat is bound. A manager started in a chat has one before its work thread exists. */
    speaksInChat: (id: CoordinatorId): boolean => (chatOf(id)?.threadId ?? null) !== null,

    /**
     * A manager not started yet starts in a chat on `deskId`: its project, the issue key taken from
     * the project's name, the composer's choices its work thread is spawned on later, and its chat
     * ticket (ensureTicket), together or not at all. Returns the ticket.
     */
    startsInChat(id: CoordinatorId, { projectId, issueKey, deskId, choices }: { projectId: string; issueKey: IssueKey; deskId: string; choices: StartChoices }, at: number): ChatTicket {
      return db().transaction(() => {
        // why the ticket first: replacing one on another desk takes back what its start kept.
        const ticket = ensureTicket(id, deskId, at);
        db().prepare("UPDATE coordinators SET project_id = ?, issue_key = ?, start_choices = ? WHERE id = ?").run(projectId, issueKey, JSON.stringify(choices), id);
        return ticket;
      })();
    },

    /**
     * What the work thread of a manager whose chat is bound, and which has no work thread yet, is
     * spawned on: the ticket it binds, the manager's name, and the composer's choices kept from its
     * start; null for any other manager.
     */
    workToStart(id: CoordinatorId): { ticket: string; name: string; choices: StartChoices } | null {
      const row = db()
        .prepare(
          `SELECT c.ticket, c.name, c.start_choices AS choices
             FROM coordinators c JOIN roles r ON r.ticket = c.ticket JOIN roles ch ON ch.ticket = c.chat_ticket
            WHERE c.id = ? AND r.thread_id IS NULL AND ch.thread_id IS NOT NULL AND c.start_choices IS NOT NULL AND c.name IS NOT NULL`,
        )
        .get(id);
      if (row === undefined) return null;
      const { choices, ...work } = workRowSchema.parse(row);
      return { ...work, choices: startChoicesSchema.parse(JSON.parse(choices)) };
    },

    /** The chat of every manager whose work thread is still to start, its chat bound: the tick starts each one whose chat passed on a message. */
    chatsAwaitingWork(): { coordinatorId: CoordinatorId; threadId: string }[] {
      return db()
        .prepare(
          `SELECT c.id AS coordinatorId, ch.thread_id AS threadId
             FROM coordinators c JOIN roles r ON r.ticket = c.ticket JOIN roles ch ON ch.ticket = c.chat_ticket
            WHERE r.thread_id IS NULL AND ch.thread_id IS NOT NULL AND c.start_choices IS NOT NULL`,
        )
        .all()
        .map((row) => awaitingRowSchema.parse(row));
    },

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
     * The manager's chat ticket on `deskId` (ensureTicket), together or not at all. The manager the
     * switch gives a chat hears of it only once the chat binds (store.ts bindTicket): until then it
     * has none.
     */
    ensureChatTicket: (id: CoordinatorId, deskId: string, at: number): ChatTicket => db().transaction(() => ensureTicket(id, deskId, at))(),

    /**
     * Takes back the manager's chat ticket while no thread has bound it, as when bb refused to spawn
     * the chat: the manager has no chat, as before the switch or its start. Together or not at all; a
     * ticket a thread bound, or none, is left as it is.
     */
    discardUnboundChat(id: CoordinatorId): void {
      db().transaction(() => {
        const unbound = chatOf(id);
        if (unbound !== null && unbound.threadId === null) dropUnbound(id, unbound.ticket);
      })();
    },

    /**
     * The Chat switch, off: the manager has no chat from now on, and, if its chat had bound (when it
     * was told it had one), its chat-switched update says so, at `at`, and its refusal goes.
     * Together or not at all; a manager with no chat is left as it is. Its chat roles stay, so an old
     * chat's thread still resolves to its manager, and the relay answers there that the chat is
     * closed. Its waiting news was posted in the chat just before (relay.ts closeChat).
     */
    dropChat(id: CoordinatorId, at: number): void {
      db().transaction(() => {
        const dropped = chatOf(id);
        if (dropped === null) return;
        db().prepare("UPDATE coordinators SET chat_ticket = NULL, chat_refusal = NULL WHERE id = ?").run(id);
        if (dropped.threadId !== null) insertEvent(db, id, { kind: "chat-switched", on: false }, at);
      })();
    },

    /** The refusal the manager's chat's last turn failed on, which its Continue answers; null: none stands, or one that doesn't read as a refusal. */
    chatRefusal(id: CoordinatorId): Refused | null {
      const row = z.object({ refusal: z.unknown() }).parse(db().prepare("SELECT chat_refusal AS refusal FROM coordinators WHERE id = ?").get(id));
      return nullableJson(refusedSchema).safeParse(row.refusal).data ?? null;
    },

    /** Keeps `refused` as the manager's chat's refusal; null: none stands. */
    keepChatRefusal(id: CoordinatorId, refused: Refused | null): void {
      db().prepare("UPDATE coordinators SET chat_refusal = ? WHERE id = ?").run(jsonOrNull(refused), id);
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
  };
}

const chatSchema = z.object({ coordinatorId: coordinatorIdSchema, threadId: z.string().min(1), workThreadId: z.string().min(1), deskId: z.string().min(1) });
const threadRowSchema = z.object({ threadId: z.string().min(1) });
const ticketRowSchema = z.object({ ticket: z.string(), threadId: z.string().nullable(), deskId: z.string().min(1) });
const workRowSchema = z.object({ ticket: z.string().min(1), name: z.string().min(1), choices: z.string() });
const awaitingRowSchema = z.object({ coordinatorId: coordinatorIdSchema, threadId: z.string().min(1) });
const refusedSchema = z.object({ reason: z.string() }) satisfies z.ZodType<Refused>;

