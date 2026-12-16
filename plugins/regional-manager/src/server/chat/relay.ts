// The relay between a manager's chat and its work thread. It forwards what the user sends, holds the
// chat's turn open (bb's Working and Stop) while the manager reads it, posts what the manager says
// with crew_reply, and, once the work turn that read the message ends, closes the chat's turn,
// posting that turn's last words when the manager said nothing (model/chat/chat-turn.ts decides;
// this file talks to bb). Every operation on one manager's chat runs through one serial path, and
// reads the chat only once it holds it, so a reply, a dispatch and a turn's end never interleave.
import { randomUUID } from "node:crypto";
import type { BbPluginApi, PluginLogger, experimental_PluginServerBridgeHost as Host, experimental_PluginServerBridgeTurnStartParams as TurnStart } from "@get-bb/plugin-sdk";
import { queuedMessageIdSchema, step, type ChatEvent, type ChatTurn, type Close } from "../../model/chat/chat-turn.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { latestTurnSeq } from "../agents/threads.ts";
import { serialBy } from "../manager/in-turn.ts";
import type { Chat } from "../store/chat-store.ts";
import type { Store } from "../store/store.ts";
import { replyAnchors, type AnchorBb } from "./reply-anchor.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type Delta = Parameters<Host["emit"]>[1][number];
type Input = TurnStart["input"];

/** The parts of bb the relay uses, down to the fields it reads. */
type RelayBb = AnchorBb & {
  log: Pick<PluginLogger, "warn">;
  events: {
    on(event: "thread.idle", handler: (payload: { thread: { id: string }; lastAssistantText: string | null }) => void): void;
    on(event: "thread.failed", handler: (payload: { thread: { id: string }; error: string | null }) => void): void;
    on(event: "message.dispatched", handler: (payload: { entry: { id: string } }) => void): void;
  };
  sdk: {
    threads: {
      send(args: { threadId: string; input: Input; mode: "queue-if-active" }): Promise<{ delivery: "sent" } | { delivery: "queued"; queuedMessage: { id: string } }>;
      get(args: { threadId: string }): Promise<{ status: Awaited<ReturnType<Threads["get"]>>["status"] }>;
      stop(args: { threadId: string }): Promise<unknown>;
    };
  };
};

type Deps = {
  bb: RelayBb;
  store: Pick<Store, "roleOfThread" | "chat" | "recordReply" | "unanchoredReplies" | "anchorReply">;
  /** Binds a thread from the ticket in its metadata, as bb's spawn answer would (spawn.ts): a chat's first turn can come before that answer. */
  bind(threadId: string): Promise<void>;
  now(): number;
};

/** What crew_reply came to: posted in the chat; refused, as the work turn already replied, the manager has no chat, or its chat isn't open yet. */
type Said = "posted" | "already-said" | "no-chat" | "not-open";

export type Relay = ReturnType<typeof createRelay>;

/** A chat's first words: its spawn's message is the plugin's, and only says the chat opened. */
const OPENED = "I'll talk with you here from now on. What I do between your messages stays in my work thread: open it with Work thread, above the composer.";
/** What a work turn that read the user's message and said nothing leaves in the chat. */
const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";
/** The answer in a thread on a desk that is no manager's chat, as one started from bb's new-thread picker. */
const NOT_A_CHAT = "This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it.";

export function createRelay({ bb, store, bind, now }: Deps) {
  /** Each desk's host, by desk id: a chat is answered through the desk it runs on. */
  const hosts = new Map<string, Host>();
  /** Each chat's open turn, by its thread. */
  const turns = new Map<string, ChatTurn>();
  const inTurn = serialBy<CoordinatorId>();
  const anchors = replyAnchors(bb, store);

  // ---- what the chat shows ---------------------------------------------------------------------
  function emit(deskId: string, threadId: string, deltas: readonly Delta[]): void {
    const host = hosts.get(deskId);
    if (host === undefined) throw new Error(`The desk ${deskId} has no bridge registered.`);
    host.emit(threadId, deltas);
  }

  /** Says `text` in a turn of its own: bb shows the chat unread, and pushes it. */
  const ownTurn = (deskId: string, threadId: string, before: readonly Delta[], text: string): void =>
    emit(deskId, threadId, [...before, { kind: "turn.open" }, ...said(newKey(), text), { kind: "turn.boundary", status: "completed" }]);

  /** One step of the chat's turn, and what it shows, in order: the turn opening, the fallback's words, its close. */
  function apply(chat: Chat, event: ChatEvent, lastWords: string | null = null): void {
    const next = step(turns.get(chat.threadId) ?? null, event);
    if (next.turn === null) turns.delete(chat.threadId);
    else turns.set(chat.threadId, next.turn);
    const deltas: Delta[] = [
      ...(next.opened ? [{ kind: "turn.open" } as const] : []),
      ...(next.fallback ? said(newKey(), lastWords === null || lastWords.trim() === "" ? NO_WORDS : lastWords) : []),
      ...(next.close === null ? [] : [boundary(next.close)]),
    ];
    if (deltas.length > 0) emit(chat.deskId, chat.threadId, deltas);
  }

  // ---- finding the manager ----------------------------------------------------------------------
  /** The manager whose chat the thread is; null: the thread is no manager's chat. */
  async function managerOfChat(threadId: string): Promise<CoordinatorId | null> {
    if (store.roleOfThread(threadId) === null) await bind(threadId);
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" ? role.coordinatorId : null;
  }

  /** Runs `act` on the manager's chat while it holds the manager's serial path; nothing when it has none. */
  const withChat = <T>(id: CoordinatorId, act: (chat: Chat) => T | Promise<T>, none: T): Promise<T> =>
    inTurn(id, () => {
      const chat = store.chat(id);
      return chat === null ? none : act(chat);
    });

  /** Runs `act` on the chat whose work thread is `workThreadId`, while it holds the path, unwaited for; nothing for any other thread. */
  function onWork(workThreadId: string, act: (chat: Chat) => void | Promise<void>): void {
    const role = store.roleOfThread(workThreadId);
    if (role?.kind === "coordinator") unwaited(withChat(role.coordinatorId, (chat) => (chat.workThreadId === workThreadId ? act(chat) : undefined), undefined));
  }

  /** Work bb's events and the desk's bridge set going without waiting on it: a failure is logged. */
  const unwaited = (work: Promise<unknown>): void =>
    void work.catch((error: unknown) => bb.log.warn(`A manager's chat missed an update; its next message or reply goes on from bb's state: ${error instanceof Error ? error.message : String(error)}`));

  // ---- the user's side: what the desk's bridge calls --------------------------------------------
  /** What the user sent in the chat on `deskId`: forwarded to the work thread, which holds the chat's turn open. */
  async function message(deskId: string, threadId: string, input: Input, clientRequestId: string): Promise<void> {
    const accepted: Delta = { kind: "input.accepted", clientRequestId };
    const id = await managerOfChat(threadId);
    if (id === null) return ownTurn(deskId, threadId, [accepted], NOT_A_CHAT);
    await inTurn(id, async () => {
      const chat = store.chat(id);
      if (chat?.threadId !== threadId) return ownTurn(deskId, threadId, [accepted], NOT_A_CHAT);
      if (isPluginOnly(input)) return ownTurn(deskId, threadId, [accepted], OPENED);
      emit(deskId, threadId, [accepted]);
      await forward(chat, input);
    });
  }

  /** Sends the user's input to the work thread as they wrote it, behind any turn it runs. */
  async function forward(chat: Chat, input: Input): Promise<void> {
    try {
      const sent = await bb.sdk.threads.send({ threadId: chat.workThreadId, input, mode: "queue-if-active" });
      apply(chat, { kind: "forwarded", delivery: sent.delivery === "sent" ? { kind: "sent" } : { kind: "queued", id: queuedMessageIdSchema.parse(sent.queuedMessage.id) } });
    } catch (error) {
      // why said in the chat: bb refused the message, so no work turn will answer it; any turn open goes on for the messages before it.
      const why = `I couldn't pass that on to my work thread: ${error instanceof Error ? error.message : String(error)}`;
      if (turns.has(chat.threadId)) emit(chat.deskId, chat.threadId, said(newKey(), why));
      else emit(chat.deskId, chat.threadId, [{ kind: "turn.open" }, { kind: "turn.boundary", status: "failed", error: { message: why } }]);
    }
  }

  /** Stop in the chat: stops the work turn and ends the chat's turn as interrupted. */
  async function stop(threadId: string): Promise<void> {
    const id = await managerOfChat(threadId);
    if (id === null) return;
    await withChat(
      id,
      async (chat) => {
        if (!turns.has(chat.threadId)) return;
        try {
          await bb.sdk.threads.stop({ threadId: chat.workThreadId });
        } finally {
          // why even when the stop failed: bb's Stop must never leave the chat Working; bb reports the failure.
          apply(chat, { kind: "stopped" });
        }
      },
      undefined,
    );
  }

  // ---- the manager's side: its tools ------------------------------------------------------------
  /**
   * crew_reply from the manager's work thread: one message per work turn, posted into the chat's open
   * turn, or a turn of its own when none is open. Recorded with the work turn it was written in,
   * which also refuses a second reply in that turn.
   */
  function reply(id: CoordinatorId, text: string): Promise<Said> {
    return withChat(
      id,
      async (chat): Promise<Said> => {
        // why: bb drops what a desk emits into a thread that has no provider session, which a chat gets with its first turn.
        if ((await latestTurnSeq(bb, chat.threadId)) === null) return "not-open";
        const workTurnSeq = await latestTurnSeq(bb, chat.workThreadId);
        if (workTurnSeq === null) throw new Error(`${chat.workThreadId} called crew_reply with no turn of its own listed.`);
        const replyId = `reply-${randomUUID()}`;
        if (!store.recordReply({ id: replyId, chat, workTurnSeq, anchorSeq: await anchors.atReply(chat.workThreadId, workTurnSeq), at: now() })) return "already-said";
        if (turns.has(chat.threadId)) emit(chat.deskId, chat.threadId, said({ providerItemId: replyId }, text));
        else emit(chat.deskId, chat.threadId, [{ kind: "turn.open" }, ...said({ providerItemId: replyId }, text), { kind: "turn.boundary", status: "completed" }]);
        apply(chat, { kind: "spoke" });
        return "posted";
      },
      "no-chat",
    );
  }

  /** crew_end_turn: the manager's silence was deliberate, so its turn's words are never posted. */
  const endedQuietly = (id: CoordinatorId): Promise<void> => withChat(id, (chat) => apply(chat, { kind: "spoke" }), undefined);

  // ---- bb's events about the work thread --------------------------------------------------------
  bb.events.on("message.dispatched", ({ entry }) => {
    const queued = queuedMessageIdSchema.parse(entry.id);
    const chatThreadId = [...turns].find(([, turn]) => turn.queued.has(queued))?.[0];
    const role = chatThreadId === undefined ? null : store.roleOfThread(chatThreadId);
    if (role?.kind === "chat") unwaited(withChat(role.coordinatorId, (chat) => apply(chat, { kind: "dispatched", id: queued }), undefined));
  });
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) =>
    onWork(thread.id, async (chat) => {
      // why unwaited, and after: the chat's turn never waits on bb's event history, and a reply anchoring missed is tried again at the next idle.
      unwaited(anchors.atTurnEnd(chat.workThreadId));
      if (!turns.has(chat.threadId)) return;
      // why read again: the idle of a wake that ended just as the user's message started its own turn must not end that turn.
      const { status } = await bb.sdk.threads.get({ threadId: chat.workThreadId });
      if (status === "idle") apply(chat, { kind: "work-ended", how: { kind: "completed" } }, lastAssistantText);
    }),
  );
  bb.events.on("thread.failed", ({ thread, error }) => onWork(thread.id, (chat) => apply(chat, { kind: "work-ended", how: { kind: "failed", message: error ?? "My work turn failed." } })));

  return {
    /** A desk's bridge registered with its host. */
    attach: (deskId: string, host: Host): void => void hosts.set(deskId, host),
    /** What the user sent in a chat, handled unwaited for: bb waits on the bridge only for acceptance. */
    message: (deskId: string, threadId: string, input: Input, clientRequestId: string): void => unwaited(message(deskId, threadId, input, clientRequestId)),
    stop,
    /**
     * bb resumed a desk thread's session, as after a restart or a reload: the chat it is comes back
     * from the store (bound from its ticket, if bb's answer to its spawn never bound it). Nothing of
     * the relay's memory carries over.
     */
    resumed: async (threadId: string): Promise<void> => void (await managerOfChat(threadId)),
    /** bb restarted or reloaded the desk: it ends these chats' open turns as interrupted, and the relay forgets them, then restores each chat from the store. */
    async recovered(threadIds: readonly string[]): Promise<void> {
      threadIds.forEach((threadId) => turns.delete(threadId));
      await Promise.all(threadIds.map((threadId) => managerOfChat(threadId)));
    },
    reply,
    endedQuietly,
  };
}

/** Whether every part of the input is the plugin's own text, which bb shows nobody: a chat's spawn message (chats.ts). */
const isPluginOnly = (input: Input): boolean => input.every((part) => part.type === "text" && part.visibility === "agent-only");

const newKey = () => ({ providerItemId: `note-${randomUUID()}` });

/** A whole message, as one item opened and closed. */
const said = (key: { providerItemId: string }, text: string): Delta[] => [
  { kind: "item.open", key, item: { type: "agentMessage", text: "" } },
  { kind: "item.close", key, status: "completed", item: { type: "agentMessage", text } },
];

const boundary = (close: Close): Delta =>
  close.kind === "failed" ? { kind: "turn.boundary", status: "failed", error: { message: close.message } } : { kind: "turn.boundary", status: close.kind };
