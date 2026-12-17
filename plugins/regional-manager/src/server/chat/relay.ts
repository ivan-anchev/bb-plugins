// The relay between a manager's chat and its work thread. It forwards what the user sends, holds the
// chat's turn open (bb's Working and Stop) while the manager reads it, posts what the manager says
// with crew_reply, and, once the work turn that read the message ends, closes the chat's turn,
// posting that turn's last words when the manager said nothing (model/chat/chat-turn.ts decides;
// this file talks to bb). Every signal bb gives about the work thread (an idle, a failure, a
// dispatch) and the tick settle the chat one way: read bb's state of the work thread, step, and
// show the step. A read that fails changes nothing, and the next signal or the tick settles from
// bb's state then. A work-thread failure ends the chat's turn; Continue retries it through bb, and
// the relay never sends, reorders or re-queues anything in the work thread's queue: bb holds a
// failed thread's queue by design and drains it once the retried turn completes. Stop takes back
// what is still queued and stops only the work turn reading the user's message. Every operation
// on one manager's chat runs through one serial path, and reads the chat only once it holds it.
import { randomUUID } from "node:crypto";
import type { PluginLogger, experimental_PluginServerBridgeHost as Host, experimental_PluginServerBridgeTurnStartParams as TurnStart } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { QUIET, queuedMessageIdSchema, step, stopping, type ChatEvent, type ChatState, type ChatStep, type Close, type Delivery, type QueuedMessageId, type Signal } from "../../model/chat/chat-turn.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { latestTurnSeq } from "../agents/threads.ts";
import { serialBy } from "../manager/in-turn.ts";
import type { Chat } from "../store/chat-store.ts";
import type { Store } from "../store/store.ts";
import { replyAnchors } from "./reply-anchor.ts";
import { lastWords, readHasEnded, readWork, retriedMessage, type WorkBb } from "./work-events.ts";

type Delta = Parameters<Host["emit"]>[1][number];
type Input = TurnStart["input"];
/** How bb took a message for the work thread: it runs at once, or waits in the queue. */
type Sent = { delivery: "sent" } | { delivery: "queued"; queuedMessage: { id: string } };

/** The parts of bb the relay uses, down to the fields it reads. */
type RelayBb = WorkBb & {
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
      stop(args: { threadId: string }): Promise<unknown>;
      queuedMessages: { delete(args: { threadId: string; queuedMessageId: string }): Promise<unknown> };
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

/** What woke the chat, and the reason bb announced a failure with (thread.failed): the one bb shows. */
type Heard = { signal: Signal; announced: string | null };
const TICK: Heard = { signal: { kind: "tick" }, announced: null };

export type Relay = ReturnType<typeof createRelay>;

/** A chat's first words: its spawn's message is the plugin's, and only says the chat opened. */
const OPENED = "I'll talk with you here from now on. What I do between your messages stays in my work thread: open it with Work thread, above the composer.";
/** What a work turn that read the user's message and said nothing leaves in the chat, or one whose words can't be read. */
const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";
/** A failure of the work thread with no chat turn open, with bb's reason. */
const failed = (reason: string): string => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;
/** What Stop says of the user's messages it couldn't take back from the work thread's queue. */
const stillQueued = (left: number): string =>
  left === 1 ? "I couldn't take back your message from my work thread's queue, so I'll still read it." : `I couldn't take back ${left} of your messages from my work thread's queue, so I'll still read them.`;
/** The answer in a thread on a desk that is no manager's chat, as one started from bb's new-thread picker. */
const NOT_A_CHAT = "This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it.";

export function createRelay({ bb, store, bind, now, signal }: Deps) {
  /** Each desk's host, by desk id: a chat is answered through the desk it runs on. */
  const hosts = new Map<string, Host>();
  /** Each chat's state, by its thread; a quiet chat has none. */
  const chats = new Map<string, ChatState>();
  /** Chats a signal couldn't settle, as bb couldn't be read: the tick settles them. */
  const unsettled = new Set<string>();
  signal.addEventListener("abort", () => {
    chats.clear();
    unsettled.clear();
  });
  const inTurn = serialBy<CoordinatorId>();
  const anchors = replyAnchors(bb, store);

  // ---- what the chat shows ---------------------------------------------------------------------
  /** Shows `deltas` in the chat; never after the plugin is disposed, when the desk's host is gone. */
  function emit(deskId: string, threadId: string, deltas: readonly Delta[]): void {
    signal.throwIfAborted();
    const host = hosts.get(deskId);
    if (host === undefined) throw new Error(`The desk ${deskId} has no bridge registered.`);
    host.emit(threadId, deltas);
  }

  /** Says `text` in a turn of its own: bb shows the chat unread, and pushes it. */
  const ownTurn = (deskId: string, threadId: string, before: readonly Delta[], text: string): void =>
    emit(deskId, threadId, [...before, { kind: "turn.open" }, ...said(newKey(), text), { kind: "turn.boundary", status: "completed" }]);

  const stateOf = (chat: Chat): ChatState => chats.get(chat.threadId) ?? QUIET;
  const isOpen = (chat: Chat): boolean => stateOf(chat).turn !== null;

  /** One step of the chat on `event`, shown. */
  const apply = (chat: Chat, event: ChatEvent): void => show(chat, step(stateOf(chat), event), null);

  /**
   * Keeps the step's state and shows it, in order: the turn opening, the fallback's words
   * (`lastWords`, null: none or unread), its close; then a failure as a turn of its own.
   */
  function show(chat: Chat, next: ChatStep, lastWords: string | null): void {
    const { state } = next;
    const quiet = state.turn === null && state.queued.size === 0 && state.blockedBy === null && !state.failing;
    if (quiet) chats.delete(chat.threadId);
    else chats.set(chat.threadId, state);
    const deltas: Delta[] = [
      ...(next.opened ? [{ kind: "turn.open" } as const] : []),
      ...(next.fallback ? said(newKey(), lastWords ?? NO_WORDS) : []),
      ...(next.close === null ? [] : [boundary(next.close)]),
      // why a message, not bb's failure row: that row offers Continue, which re-submits the user's last message, answered long ago.
      ...(next.failure === null ? [] : [{ kind: "turn.open" } as const, ...said(newKey(), failed(next.failure)), { kind: "turn.boundary", status: "completed" } as const]),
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

  /** Work bb's events and the desk's bridge set going without waiting on it: a failure is logged. */
  const unwaited = (work: Promise<unknown>): void =>
    void work.catch((error: unknown) => bb.log.warn(`A manager's chat missed an update; its next message or reply goes on from bb's state, and the tick settles it: ${messageOf(error)}`));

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
        apply(chat, { kind: "asked" });
        return forward(chat, async () => deliveryOf(await send(chat, input)));
      }
      // why the plugin's own text is either: the chat's spawn message, or bb's Continue of a failed turn.
      const retry = await retriedMessage(bb, threadId, clientRequestId);
      if (retry === null) return ownTurn(deskId, threadId, [accepted], OPENED);
      emit(deskId, threadId, [accepted]);
      await forward(chat, () => continued(chat, retry.original));
    });
  }

  const send = (chat: Chat, input: Input): Promise<Sent> => bb.sdk.threads.send({ threadId: chat.workThreadId, input, mode: "queue-if-active" });

  /**
   * bb's Continue under a chat turn a failure closed: bb retries the failed work turn while that
   * failure still stands (it continues it, or sends its message again when the provider never took
   * it), and drains the user's queued messages once it completes; once the work thread has moved
   * on, `original`, the message the user's Continue names, is sent again as they wrote it.
   */
  async function continued(chat: Chat, original: Input | null): Promise<Delivery> {
    const blocked = stateOf(chat).blockedBy;
    const retried = blocked === null ? null : await retryFailed(chat, blocked.request);
    if (retried !== null) return blocked?.read === true ? retried : { kind: "behind" };
    if (original === null) throw new Error("bb no longer shows the message this retries, so send it again.");
    return deliveryOf(await send(chat, original));
  }

  /** bb's retry of the work thread's failed turn by its request; null: bb answers it no longer stands, as the work thread moved on. */
  async function retryFailed(chat: Chat, turnRequestId: string): Promise<Delivery | null> {
    try {
      const retried = await bb.sdk.threads.retry({ threadId: chat.workThreadId, turnRequestId });
      return retried.delivery === "sent" ? { kind: "sent" } : { kind: "queued", id: queuedMessageIdSchema.parse(retried.queuedMessageId) };
    } catch (error) {
      if (noFailedTurnSchema.safeParse(error).success) return null;
      throw error;
    }
  }

  /** Passes the user's message on to the work thread with `deliver`, behind any turn it runs, and holds the chat's turn open for it. */
  async function forward(chat: Chat, deliver: () => Promise<Delivery>): Promise<void> {
    try {
      apply(chat, { kind: "forwarded", delivery: await deliver() });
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
   * taken back or confirmed is said in the chat instead.
   */
  async function stop(threadId: string): Promise<void> {
    const id = await managerOfChat(threadId);
    if (id === null) return;
    await withChat(
      id,
      async (chat) => {
        const state = stateOf(chat);
        if (state.turn === null) return;
        const { takeBack, stopWork } = stopping(state);
        const taken = await takeBackQueued(chat, takeBack);
        // why stop on a dispatch Stop saw: the message that left the queue is what the work thread now reads.
        const unstopped = stopWork || taken.dispatched ? await stopReading(chat) : null;
        const notes = [
          ...(taken.unconfirmed !== null ? [`I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: ${taken.unconfirmed}`] : taken.left.length === 0 ? [] : [stillQueued(taken.left.length)]),
          ...(unstopped === null ? [] : [unstopped]),
        ];
        if (notes.length > 0) emit(chat.deskId, chat.threadId, said(newKey(), notes.join(" ")));
        apply(chat, { kind: "stopped", left: new Set(taken.left) });
      },
      undefined,
    );
  }

  /**
   * Deletes each message from the work thread's queue, then reads the queue again to confirm: the
   * ones left in it, and whether one left it otherwise (bb sent it meanwhile, so a work turn reads
   * it). When the queue can't be read, `unconfirmed` says why, and the ones bb refused to delete
   * count as left: no turn is stopped on a doubt.
   */
  async function takeBackQueued(chat: Chat, ids: readonly QueuedMessageId[]): Promise<{ left: readonly QueuedMessageId[]; dispatched: boolean; unconfirmed: string | null }> {
    if (ids.length === 0) return { left: [], dispatched: false, unconfirmed: null };
    const refused: QueuedMessageId[] = [];
    for (const queuedMessageId of ids) await bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId }).catch(() => refused.push(queuedMessageId));
    try {
      const queue = new Set((await bb.sdk.threads.queuedMessages.list({ threadId: chat.workThreadId })).map(({ id }) => id));
      return { left: ids.filter((id) => queue.has(id)), dispatched: refused.some((id) => !queue.has(id)), unconfirmed: null };
    } catch (error) {
      return { left: refused, dispatched: false, unconfirmed: messageOf(error) };
    }
  }

  /**
   * Stops the work turn reading the user's latest message, unless the work thread's events show it
   * ended already, when another may run; what to say when bb refused (null: stopped, or nothing to
   * stop). why stop when the events can't be read: the chat's state says that turn reads the message.
   */
  async function stopReading(chat: Chat): Promise<string | null> {
    if (await readHasEnded(bb, chat.workThreadId).catch(() => false)) return null;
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

  // ---- bb's signals about the work thread -------------------------------------------------------
  /**
   * Settles the chat from bb's state of its work thread now: reads it, steps, and shows the step,
   * reading the turn's last words only when the fallback is due. why every signal and the tick
   * come here: a read that throws changes nothing, and the next one runs the same code on bb's
   * state then, so a missed or failed signal is never lost.
   */
  async function settle(chat: Chat, heard: Heard): Promise<void> {
    const state = stateOf(chat);
    const work = await readWork(bb, chat.workThreadId, state, heard.announced);
    signal.throwIfAborted();
    const next = step(state, { kind: "work", now: work, signal: heard.signal });
    // why a failed read gives no words: the fallback never holds the turn open.
    const words = next.fallback ? await lastWords(bb, chat.workThreadId).catch(unreadWords(chat)) : null;
    show(chat, next, words);
    unsettled.delete(chat.threadId);
    for (const { id } of work.gaveUp) await takeOut(chat, id);
  }

  /** What a failed read of the turn's last words leaves: none, logged. */
  const unreadWords =
    (chat: Chat) =>
    (error: unknown): null => {
      bb.log.warn(`Could not read the last words of ${chat.workThreadId}'s turn; the chat says it ended without a reply: ${messageOf(error)}`);
      return null;
    };

  /** A message bb gave up sending is taken out of the work thread's queue, where it would never run. */
  const takeOut = (chat: Chat, id: QueuedMessageId): Promise<void> =>
    bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId: id }).then(
      () => undefined,
      (error: unknown) => bb.log.warn(`Could not take the failed message ${id} out of the queue of ${chat.workThreadId}; it stays there, failed: ${messageOf(error)}`),
    );

  /** Settles the manager's chat while it holds the path, unwaited for; a chat it couldn't settle is left for the tick. */
  function settleUnwaited(chatThreadId: string, id: CoordinatorId, heard: Heard): void {
    const settling = withChat(id, (chat) => settle(chat, heard), undefined);
    unwaited(settling.catch((error: unknown) => {
      if (!signal.aborted) unsettled.add(chatThreadId);
      throw error;
    }));
  }

  /** The chat whose work thread is `workThreadId`, with its manager; null for any other thread. */
  function chatOfWork(workThreadId: string): { id: CoordinatorId; chat: Chat } | null {
    const role = store.roleOfThread(workThreadId);
    const chat = role?.kind === "coordinator" ? store.chat(role.coordinatorId) : null;
    return role?.kind === "coordinator" && chat?.workThreadId === workThreadId ? { id: role.coordinatorId, chat } : null;
  }

  bb.events.on("message.dispatched", ({ entry }) => {
    const queued = queuedMessageIdSchema.parse(entry.id);
    const chatThreadId = [...chats].find(([, { queued: ids }]) => ids.has(queued))?.[0];
    const role = chatThreadId === undefined ? null : store.roleOfThread(chatThreadId);
    if (chatThreadId !== undefined && role?.kind === "chat") settleUnwaited(chatThreadId, role.coordinatorId, { signal: { kind: "dispatched" }, announced: null });
  });
  bb.events.on("thread.idle", ({ thread }) => {
    const work = chatOfWork(thread.id);
    if (work === null) return;
    // why unwaited: the chat's turn never waits on anchoring, and a reply anchoring missed is tried again at the next idle.
    unwaited(anchors.atTurnEnd(thread.id));
    settleUnwaited(work.chat.threadId, work.id, { signal: { kind: "idle" }, announced: null });
  });
  bb.events.on("thread.failed", ({ thread, error }) => {
    const work = chatOfWork(thread.id);
    if (work !== null) settleUnwaited(work.chat.threadId, work.id, { signal: { kind: "failed" }, announced: error });
  });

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
    /** The tick: each chat with anything open, waiting or standing, or a signal it couldn't settle, settles from bb's state. */
    async tick(): Promise<void> {
      for (const threadId of new Set([...chats.keys(), ...unsettled])) {
        const role = store.roleOfThread(threadId);
        if (role?.kind === "chat") await withChat(role.coordinatorId, (chat) => settle(chat, TICK), undefined);
        else unsettled.delete(threadId);
      }
    },
  };
}

/** How bb took the message: at once, or into the work thread's queue. */
const deliveryOf = (sent: Sent): Delivery => (sent.delivery === "sent" ? { kind: "sent" } : { kind: "queued", id: queuedMessageIdSchema.parse(sent.queuedMessage.id) });

/** bb's answer to a retry of a failed turn that no longer stands: the thread moved on, or never failed (requireFailedTurn, bb 0.52). */
const noFailedTurnSchema = z.object({ status: z.literal(409), code: z.literal("no_failed_turn") });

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
