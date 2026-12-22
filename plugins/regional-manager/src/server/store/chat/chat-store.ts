import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Refused } from "../../../model/chat/chat-turn.ts";
import { startChoicesSchema, type StartChoices } from "../../../contract.ts";
import type { IssueKey } from "../../../model/issue/key/issue-key.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { insertEvent } from "../inbox/inbox-store.ts";
import { insertTicket } from "../issue/agents-store.ts";
import { jsonOrNull, nullableJson, type Db } from "../rows.ts";

export type Chat = z.infer<typeof chatSchema>;

type ChatTicket = { ticket: string; threadId: string | null; deskId: string };

export function chatStore(db: Db) {
  function chatOf(id: CoordinatorId): ChatTicket | null {
    const row = db()
      .prepare("SELECT c.chat_ticket AS ticket, r.thread_id AS threadId, json_extract(r.role, '$.deskId') AS deskId FROM coordinators c JOIN roles r ON r.ticket = c.chat_ticket WHERE c.id = ?")
      .get(id);
    return row === undefined ? null : ticketRowSchema.parse(row);
  }

  function ensureTicket(id: CoordinatorId, deskId: string, at: number): ChatTicket {
    const existing = chatOf(id);
    if (existing !== null && (existing.threadId !== null || existing.deskId === deskId)) return existing;
    if (existing !== null) dropUnbound(id, existing.ticket);
    const ticket = randomUUID();
    insertTicket(db, ticket, { kind: "chat", coordinatorId: id, deskId }, at);
    db().prepare("UPDATE coordinators SET chat_ticket = ? WHERE id = ?").run(ticket, id);
    return { ticket, threadId: null, deskId };
  }

  function dropUnbound(id: CoordinatorId, ticket: string): void {
    db().prepare("UPDATE coordinators SET chat_ticket = NULL, start_choices = NULL WHERE id = ?").run(id);
    db().prepare("DELETE FROM roles WHERE ticket = ?").run(ticket);
  }

  return {
    chatOf,

    speaksInChat: (id: CoordinatorId): boolean => (chatOf(id)?.threadId ?? null) !== null,

    startsInChat(id: CoordinatorId, { projectId, issueKey, deskId, choices }: { projectId: string; issueKey: IssueKey; deskId: string; choices: StartChoices }, at: number): ChatTicket {
      return db().transaction(() => {
        const ticket = ensureTicket(id, deskId, at);
        db().prepare("UPDATE coordinators SET project_id = ?, issue_key = ?, start_choices = ? WHERE id = ?").run(projectId, issueKey, JSON.stringify(choices), id);
        return ticket;
      })();
    },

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

    ensureChatTicket: (id: CoordinatorId, deskId: string, at: number): ChatTicket => db().transaction(() => ensureTicket(id, deskId, at))(),

    discardUnboundChat(id: CoordinatorId): void {
      db().transaction(() => {
        const unbound = chatOf(id);
        if (unbound !== null && unbound.threadId === null) dropUnbound(id, unbound.ticket);
      })();
    },

    dropChat(id: CoordinatorId, at: number): void {
      db().transaction(() => {
        const dropped = chatOf(id);
        if (dropped === null) return;
        db().prepare("UPDATE coordinators SET chat_ticket = NULL, chat_refusal = NULL WHERE id = ?").run(id);
        if (dropped.threadId !== null) insertEvent(db, id, { kind: "chat-switched", on: false }, at);
      })();
    },

    chatRefusal(id: CoordinatorId): Refused | null {
      const row = z.object({ refusal: z.unknown() }).parse(db().prepare("SELECT chat_refusal AS refusal FROM coordinators WHERE id = ?").get(id));
      return nullableJson(refusedSchema).safeParse(row.refusal).data ?? null;
    },

    keepChatRefusal(id: CoordinatorId, refused: Refused | null): void {
      db().prepare("UPDATE coordinators SET chat_refusal = ? WHERE id = ?").run(jsonOrNull(refused), id);
    },

    chatThreadsOf(id: CoordinatorId): string[] {
      return db()
        .prepare("SELECT thread_id AS threadId FROM roles WHERE json_extract(role, '$.kind') = 'chat' AND json_extract(role, '$.coordinatorId') = ? AND thread_id IS NOT NULL ORDER BY rowid")
        .all(id)
        .map((row) => threadRowSchema.parse(row).threadId);
    },
  };
}

const chatSchema = z.object({ coordinatorId: coordinatorIdSchema, threadId: z.string().min(1), workThreadId: z.string().min(1), deskId: z.string().min(1) });
const threadRowSchema = z.object({ threadId: z.string().min(1) });
const ticketRowSchema = z.object({ ticket: z.string(), threadId: z.string().nullable(), deskId: z.string().min(1) });
const workRowSchema = z.object({ ticket: z.string().min(1), name: z.string().min(1), choices: z.string() });
const refusedSchema = z.object({ reason: z.string() }) satisfies z.ZodType<Refused>;

