// The relay between a manager's chat and its work thread. It forwards what the user sends, holds the
// chat's turn open (bb's Working and Stop) while the manager reads it, posts what the manager says
// with crew_reply, and, once the work turn that read the message ends, closes the chat's turn,
// posting that turn's last words when the manager said nothing (model/chat/chat-turn.ts decides;
// this file talks to bb). Only the work turn holding the forwarded message closes the chat's turn
// (work-events.ts). Stop takes back what is still queued and stops only the work turn reading the
// user's message. A wake's failure shows one row per failing streak. Every operation on one
// manager's chat runs through one serial path, and reads the chat only once it holds it, so a
// reply, a dispatch and a turn's end never interleave.
import { randomUUID } from "node:crypto";
import type { BbPluginApi, PluginLogger, experimental_PluginServerBridgeHost as Host, experimental_PluginServerBridgeTurnStartParams as TurnStart } from "@get-bb/plugin-sdk";
import { QUIET, queuedMessageIdSchema, step, stopping, type ChatEvent, type ChatState, type ChatTurn, type Close, type QueuedMessageId, type WorkEnd } from "../../model/chat/chat-turn.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { latestTurnSeq } from "../agents/threads.ts";
import { serialBy } from "../manager/in-turn.ts";
import type { Chat } from "../store/chat-store.ts";
import type { Store } from "../store/store.ts";
import { replyAnchors } from "./reply-anchor.ts";
import { failedRead, readTurn, retriedMessage, type WorkEventsBb } from "./work-events.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type Delta = Parameters<Host["emit"]>[1][number];
type Input = TurnStart["input"];
/** How bb took a message for the work thread: it runs at once, or waits in the queue. */
type Sent = { delivery: "sent" } | { delivery: "queued"; queuedMessage: { id: string } };

/** The parts of bb the relay uses, down to the fields it reads. */
type RelayBb = WorkEventsBb & {
  log: Pick<PluginLogger, "warn">;
  events: {
    on(event: "thread.idle", handler: (payload: { thread: { id: string } }) => void): void;
    on(event: "thread.failed", handler: (payload: { thread: { id: string }; error: string | null }) => void): void;
    on(event: "message.dispatched", handler: (payload: { entry: { id: string } }) => void): void;
  };
  sdk: {
    threads: {
      send(args: { threadId: string; input: Input; mode: "queue-if-active" }): Promise<Sent>;
      retry(args: { threadId: string; turnRequestId: string }): Promise<{ delivery: "sent" } | { delivery: "queued"; queuedMessageId: string }>;
      get(args: { threadId: string }): Promise<{ status: Awaited<ReturnType<Threads["get"]>>["status"] }>;
      stop(args: { threadId: string }): Promise<unknown>;
      queuedMessages: {
        list(args: { threadId: string }): Promise<readonly { id: string; state: string; failureReason: string | null }[]>;
        delete(args: { threadId: string; queuedMessageId: string }): Promise<unknown>;
        send(args: { threadId: string; queuedMessageId: string; mode: "auto" }): Promise<{ delivery: "sent" | "queued" }>;
      };
    };
  };
};

type Deps = {
  bb: RelayBb;
  store: Pick<Store, "roleOfThread" | "chat" | "recordReply" | "unanchoredReplies" | "anchorReply">;
  /** Binds a thread from the ticket in its metadata, as bb's spawn answer would (spawn.ts): a chat's first turn can come before that answer. */
  bind(threadId: string): Promise<void>;
  now(): number;
  /** Aborts as the plugin is disposed: what the relay remembers goes with it. */
  signal: AbortSignal;
};

/** What crew_reply came to: posted in the chat; refused, as the work turn already replied, the manager has no chat, or its chat isn't open yet. */
type Said = "posted" | "already-said" | "no-chat" | "not-open";

export type Relay = ReturnType<typeof createRelay>;

/** A chat's first words: its spawn's message is the plugin's, and only says the chat opened. */
const OPENED = "I'll talk with you here from now on. What I do between your messages stays in my work thread: open it with Work thread, above the composer.";
/** What a work turn that read the user's message and said nothing leaves in the chat. */
const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";
/** A failure the chat tells, with bb's reason: a work turn's, or a message bb gave up sending. */
const failed = (reason: string): string => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;
/** What Stop says of the user's messages it couldn't take back from the work thread's queue. */
const stillQueued = (left: number): string =>
  left === 1 ? "I couldn't take back your message from my work thread's queue, so I'll still read it." : `I couldn't take back ${left} of your messages from my work thread's queue, so I'll still read them.`;
/** What a work turn's failure says when bb gives no reason. */
const NO_REASON = "My work turn failed.";
/** The answer in a thread on a desk that is no manager's chat, as one started from bb's new-thread picker. */
const NOT_A_CHAT = "This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it.";

export function createRelay({ bb, store, bind, now, signal }: Deps) {
  /** Each desk's host, by desk id: a chat is answered through the desk it runs on. */
  const hosts = new Map<string, Host>();
  /** Each chat's open turn and failing streak, by its thread; a quiet chat has none. */
  const chats = new Map<string, ChatState>();
  signal.addEventListener("abort", () => chats.clear());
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

  const stateOf = (chat: Chat): ChatState => chats.get(chat.threadId) ?? QUIET;
  const isOpen = (chat: Chat): boolean => stateOf(chat).turn !== null;

  /**
   * One step of the chat, and what it shows, in order: the turn opening, the fallback's words, a
   * failure inside the turn, its close; or, with no turn open, a failure as a turn of its own.
   */
  function apply(chat: Chat, event: ChatEvent, lastWords: string | null = null): void {
    const wasOpen = isOpen(chat);
    const next = step(stateOf(chat), event);
    if (next.state.turn === null && !next.state.failing) chats.delete(chat.threadId);
    else chats.set(chat.threadId, next.state);
    const failure = next.failure === null ? [] : said(newKey(), failed(next.failure));
    const inTurn = wasOpen || next.opened;
    const deltas: Delta[] = [
      ...(next.opened ? [{ kind: "turn.open" } as const] : []),
      ...(next.fallback ? said(newKey(), lastWords ?? NO_WORDS) : []),
      ...(inTurn ? failure : []),
      ...(next.close === null ? [] : [boundary(next.close)]),
      // why a message, not bb's failure row: that row offers Continue, which re-submits the user's last message, answered long ago.
      ...(inTurn || failure.length === 0 ? [] : [{ kind: "turn.open" } as const, ...failure, { kind: "turn.boundary", status: "completed" } as const]),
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
    void work.catch((error: unknown) => bb.log.warn(`A manager's chat missed an update; its next message or reply goes on from bb's state, and the tick closes a turn left open: ${messageOf(error)}`));

  // ---- the user's side: what the desk's bridge calls --------------------------------------------
  /** What the user sent in the chat on `deskId`: forwarded to the work thread, which holds the chat's turn open. */
  async function message(deskId: string, threadId: string, input: Input, clientRequestId: string): Promise<void> {
    const accepted: Delta = { kind: "input.accepted", clientRequestId };
    const id = await managerOfChat(threadId);
    if (id === null) return ownTurn(deskId, threadId, [accepted], NOT_A_CHAT);
    await inTurn(id, async () => {
      const chat = store.chat(id);
      if (chat?.threadId !== threadId) return ownTurn(deskId, threadId, [accepted], NOT_A_CHAT);
      if (!isPluginOnly(input)) {
        emit(deskId, threadId, [accepted]);
        return forward(chat, () => send(chat, input));
      }
      // why the plugin's own text is either: the chat's spawn message, or bb's Retry (Continue) of a failed turn.
      const retry = await retriedMessage(bb, threadId, clientRequestId);
      if (retry === null) return ownTurn(deskId, threadId, [accepted], OPENED);
      emit(deskId, threadId, [accepted]);
      await forward(chat, () => retried(chat, retry.original));
    });
  }

  const send = (chat: Chat, input: Input): Promise<Sent> => bb.sdk.threads.send({ threadId: chat.workThreadId, input, mode: "queue-if-active" });

  /**
   * bb's Retry of the user's failed message: while its failed work turn is still the work thread's
   * latest, bb retries that turn by its request (it continues it, or sends the message again when
   * the provider never took it); once a wake has come since, the message is sent again as the user
   * wrote it.
   */
  async function retried(chat: Chat, original: Input | null): Promise<Sent> {
    const turnRequestId = await failedRead(bb, chat.workThreadId);
    if (turnRequestId !== null) {
      const retry = await bb.sdk.threads.retry({ threadId: chat.workThreadId, turnRequestId });
      return retry.delivery === "sent" ? retry : { delivery: "queued", queuedMessage: { id: retry.queuedMessageId } };
    }
    if (original === null) throw new Error("bb no longer shows the message this retries, so send it again.");
    return send(chat, original);
  }

  /** Passes the user's message on to the work thread with `send`, behind any turn it runs, and holds the chat's turn open for it. */
  async function forward(chat: Chat, send: () => Promise<Sent>): Promise<void> {
    try {
      const sent = await send();
      apply(chat, { kind: "forwarded", delivery: sent.delivery === "sent" ? { kind: "sent" } : { kind: "queued", id: queuedMessageIdSchema.parse(sent.queuedMessage.id) } });
    } catch (error) {
      // why said in the chat: bb refused the message, so no work turn will answer it; any turn open goes on for the messages before it.
      const why = `I couldn't pass that on to my work thread: ${messageOf(error)}`;
      if (isOpen(chat)) emit(chat.deskId, chat.threadId, said(newKey(), why));
      else emit(chat.deskId, chat.threadId, [{ kind: "turn.open" }, { kind: "turn.boundary", status: "failed", error: { message: why } }]);
    }
  }

  /**
   * Stop in the chat: takes back the user's messages still queued in the work thread, stops the work
   * turn reading one, and leaves a wake running ahead of them alone; then ends the chat's turn as
   * interrupted. why it always ends: bb ends the turn whatever the desk answers, so what couldn't be
   * taken back is said in the chat instead.
   */
  async function stop(threadId: string): Promise<void> {
    const id = await managerOfChat(threadId);
    if (id === null) return;
    await withChat(
      id,
      async (chat) => {
        const turn = stateOf(chat).turn;
        if (turn === null) return;
        const notes = await takeBackAll(chat, turn);
        if (notes.length > 0) emit(chat.deskId, chat.threadId, said(newKey(), notes.join(" ")));
        apply(chat, { kind: "stopped" });
      },
      undefined,
    );
  }

  /**
   * Takes back what Stop takes back for `turn` (chat-turn.ts stopping), never failing: what it
   * couldn't take back, or couldn't confirm, is what it returns to say.
   */
  async function takeBackAll(chat: Chat, turn: ChatTurn): Promise<string[]> {
    const { takeBack, stopWork } = stopping(turn);
    const queued = await takeBackQueued(chat, takeBack).catch((error: unknown) => ({ unconfirmed: messageOf(error) }));
    if ("unconfirmed" in queued) {
      // why stop then: a message that may have left the queue may be what the work thread now reads.
      const unstopped = await stopReading(chat);
      return [`I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: ${queued.unconfirmed}`, ...(unstopped === null ? [] : [unstopped])];
    }
    const unstopped = stopWork || queued.dispatched ? await stopReading(chat) : null;
    return [...(queued.left === 0 ? [] : [stillQueued(queued.left)]), ...(unstopped === null ? [] : [unstopped])];
  }

  /**
   * Deletes each message from the work thread's queue, then reads the queue again to confirm: how
   * many are left in it, and whether one left it otherwise (bb sent it meanwhile, so a work turn reads it).
   */
  async function takeBackQueued(chat: Chat, ids: readonly QueuedMessageId[]): Promise<{ left: number; dispatched: boolean }> {
    if (ids.length === 0) return { left: 0, dispatched: false };
    const refused = new Set<string>();
    for (const queuedMessageId of ids) await bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId }).catch(() => refused.add(queuedMessageId));
    const queue = new Set((await bb.sdk.threads.queuedMessages.list({ threadId: chat.workThreadId })).map(({ id }) => id));
    return { left: ids.filter((id) => queue.has(id)).length, dispatched: [...refused].some((id) => !queue.has(id)) };
  }

  /**
   * Stops the work turn reading the user's latest message, unless the work thread shows it ended
   * already, when another may run; what to say when bb refused (null: stopped, or nothing to stop).
   * why stop when the events can't be read: the turn the chat waits on is the likeliest one running.
   */
  async function stopReading(chat: Chat): Promise<string | null> {
    const read = await readTurn(bb, chat.workThreadId).catch(() => null);
    if (read?.kind === "ended") return null;
    try {
      await bb.sdk.threads.stop({ threadId: chat.workThreadId });
      return null;
    } catch (error) {
      return `I couldn't stop my work turn, so it may still answer you: ${messageOf(error)}`;
    }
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
        if (isOpen(chat)) emit(chat.deskId, chat.threadId, said({ providerItemId: replyId }, text));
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
  /**
   * A turn of the work thread ended, as bb announced: when the chat's turn waits on a work turn
   * reading the user's message, the work thread's events say whether this was that turn's end, with
   * its last words; any other end is a wake's, or one bb announced after the next turn began. After
   * a failure, the turn's next message waiting in the queue is sent.
   */
  async function workEnded(chat: Chat, how: WorkEnd): Promise<void> {
    if ((await applyEnd(chat, how)).kind === "failed") await sendNext(chat);
  }

  /** Steps the chat on a work turn's end: the reading turn's, when the work thread's events show it ended, or another's; how the turn ended. */
  async function applyEnd(chat: Chat, how: WorkEnd): Promise<WorkEnd> {
    if (stateOf(chat).turn?.work.kind !== "reading") {
      apply(chat, { kind: "other-ended", how });
      return how;
    }
    const read = await readTurn(bb, chat.workThreadId);
    signal.throwIfAborted();
    if (read.kind === "running") {
      apply(chat, { kind: "other-ended", how });
      return how;
    }
    apply(chat, { kind: "read-ended", how: read.how }, read.lastWords);
    return read.how;
  }

  /**
   * After a work turn failed, sends the oldest of the turn's messages still queued: bb sends nothing
   * queued to a thread whose turn failed, as it drains idle threads only (bb 0.52, seen live).
   */
  async function sendNext(chat: Chat): Promise<void> {
    const turn = stateOf(chat).turn;
    const [next] = turn?.work.kind === "waiting" ? turn.queued : [];
    if (next === undefined) return;
    const sent = await bb.sdk.threads.queuedMessages.send({ threadId: chat.workThreadId, queuedMessageId: next, mode: "auto" });
    signal.throwIfAborted();
    if (sent.delivery === "sent") apply(chat, { kind: "dispatched", id: next });
  }

  /**
   * The tick's backstop, so an end the relay missed never leaves the chat Working for good: a
   * message of the turn's that bb gave up sending is lost, with bb's reason; one waiting behind a
   * failed work thread is sent; and the turn closes when bb reads its work thread settled, idle or
   * failed, with none of its messages queued, as the work thread's events show the turn that read
   * the last one ended.
   */
  async function settleIfIdle(chat: Chat): Promise<void> {
    const turn = stateOf(chat).turn;
    if (turn === null) return;
    const [{ status }, queue] = await Promise.all([bb.sdk.threads.get({ threadId: chat.workThreadId }), bb.sdk.threads.queuedMessages.list({ threadId: chat.workThreadId })]);
    signal.throwIfAborted();
    const ours = queue.filter(({ id }) => turn.queued.has(queuedMessageIdSchema.parse(id)));
    for (const { id, failureReason } of ours.filter(({ state }) => state === "failed_exhausted")) await giveUp(chat, queuedMessageIdSchema.parse(id), failureReason);
    if (status === "error" && ours.some(({ state }) => state !== "failed_exhausted")) return sendNext(chat);
    if ((status !== "idle" && status !== "error") || ours.some(({ state }) => state !== "failed_exhausted") || !isOpen(chat)) return;
    const read = await readTurn(bb, chat.workThreadId);
    signal.throwIfAborted();
    apply(chat, { kind: "settled", how: read.kind === "ended" ? read.how : { kind: "completed" } }, read.kind === "ended" ? read.lastWords : null);
  }

  /** A message bb gave up sending is lost to the chat's turn, with bb's reason, and taken out of the work thread's queue, where it would never run. */
  async function giveUp(chat: Chat, id: QueuedMessageId, reason: string | null): Promise<void> {
    apply(chat, { kind: "undeliverable", id, reason: reason ?? "bb gave up sending it." });
    await bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId: id }).catch((error: unknown) => bb.log.warn(`Could not take the failed message ${id} out of the queue of ${chat.workThreadId}; it stays there, failed: ${messageOf(error)}`));
  }

  bb.events.on("message.dispatched", ({ entry }) => {
    const queued = queuedMessageIdSchema.parse(entry.id);
    const chatThreadId = [...chats].find(([, { turn }]) => turn?.queued.has(queued) === true)?.[0];
    const role = chatThreadId === undefined ? null : store.roleOfThread(chatThreadId);
    if (role?.kind === "chat") unwaited(withChat(role.coordinatorId, (chat) => apply(chat, { kind: "dispatched", id: queued }), undefined));
  });
  bb.events.on("thread.idle", ({ thread }) =>
    onWork(thread.id, async (chat) => {
      // why unwaited: the chat's turn never waits on anchoring, and a reply anchoring missed is tried again at the next idle.
      unwaited(anchors.atTurnEnd(chat.workThreadId));
      await workEnded(chat, { kind: "completed" });
    }),
  );
  bb.events.on("thread.failed", ({ thread, error }) => onWork(thread.id, (chat) => workEnded(chat, { kind: "failed", message: error ?? NO_REASON })));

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
      threadIds.forEach((threadId) => chats.delete(threadId));
      await Promise.all(threadIds.map((threadId) => managerOfChat(threadId)));
    },
    reply,
    endedQuietly,
    /** The tick: each chat whose turn is open is closed if bb reads its work thread settled. */
    async tick(): Promise<void> {
      for (const [threadId, { turn }] of [...chats]) {
        const role = store.roleOfThread(threadId);
        if (turn !== null && role?.kind === "chat") await withChat(role.coordinatorId, settleIfIdle, undefined);
      }
    },
  };
}

/** Whether every part of the input is the plugin's own text, which bb shows nobody: a chat's spawn message (chats.ts). */
const isPluginOnly = (input: Input): boolean => input.every((part) => part.type === "text" && part.visibility === "agent-only");

const newKey = () => ({ providerItemId: `note-${randomUUID()}` });

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A whole message, as one item opened and closed. */
const said = (key: { providerItemId: string }, text: string): Delta[] => [
  { kind: "item.open", key, item: { type: "agentMessage", text: "" } },
  { kind: "item.close", key, status: "completed", item: { type: "agentMessage", text } },
];

const boundary = (close: Close): Delta =>
  close.kind === "failed" ? { kind: "turn.boundary", status: "failed", error: { message: close.message } } : { kind: "turn.boundary", status: close.kind };
