// What the relay holds of each manager's chat, shared by its parts: each chat's turn (chat-turn.ts
// ChatState), the desks' hosts it shows through, and the manager's one serial path, which every
// operation on its chat runs through, reading the chat only once it holds it. In memory only, but
// for a refusal, which the store keeps for Continue after a reload or a restart.
import type { PluginLogger, experimental_PluginServerBridgeHost as Host, experimental_PluginServerBridgeTurnStartParams as TurnStart } from "@get-bb/plugin-sdk";
import { messageOf } from "../../../error-text.ts";
import { holderOf, QUIET, type ChatState, type ChatStep, type Refused } from "../../../model/chat/chat-turn.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { latestTurnSeq } from "../../agents/threads.ts";
import { serialBy } from "../../manager/in-turn.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Store } from "../../store/store.ts";
import type { WorkBb } from "../work-events.ts";
import { said, newKey, type Delta } from "./said.ts";

export type Input = TurnStart["input"];
/** How bb took a message for the work thread: it runs at once, recorded as the event at `messageSequence` (null: none recorded, as for /clear), or waits in the queue. */
type Sent = { delivery: "sent"; messageSequence: number | null } | { delivery: "queued"; queuedMessage: { id: string } };
/** bb's word of a queue row, with the thread it was queued in. */
export type RowEvent = { entry: { id: string; threadId: string } };

/** The parts of bb the relay uses, down to the fields it reads. */
export type RelayBb = WorkBb & {
  /** The plugin's id, which an issue's link names. */
  pluginId: string;
  log: Pick<PluginLogger, "warn">;
  events: {
    on(event: "thread.idle", handler: (payload: { thread: { id: string } }) => void): void;
    on(event: "thread.failed", handler: (payload: { thread: { id: string }; error: string | null }) => void): void;
    on(event: "message.dispatched" | "message.cancelled", handler: (payload: RowEvent) => void): void;
  };
  sdk: {
    threads: {
      send(args: { threadId: string; input: Input; mode: "queue-if-active" }): Promise<Sent>;
      update(args: { threadId: string; model: string; reasoningLevel?: string }): Promise<unknown>;
      retry(args: { threadId: string; turnRequestId: string }): Promise<{ delivery: "sent" } | { delivery: "queued"; queuedMessageId: string }>;
      stop(args: { threadId: string }): Promise<unknown>;
      queuedMessages: { delete(args: { threadId: string; queuedMessageId: string }): Promise<unknown> };
    };
  };
};

export type RelayStore = Pick<Store, "roleOfThread" | "chat" | "chatOf" | "recordNote" | "recordAnswer" | "insertNotes" | "unanchoredReplies" | "anchorReply" | "messageOf" | "chatRefusal" | "keepChatRefusal" | "waitingNotes" | "owedPointers" | "dropPointers" | "markPosted" | "managersWithNewsWaiting">;

type Deps = {
  bb: RelayBb;
  store: RelayStore;
  /** Binds a thread from the ticket in its metadata, as bb's spawn answer would (spawn.ts): a chat's first turn can come before that answer. */
  bind(threadId: string): Promise<void>;
  /** Aborts as the plugin is disposed: what the relay remembers goes with it. */
  signal: AbortSignal;
};

export type RelayState = ReturnType<typeof createRelayState>;

export function createRelayState({ bb, store, bind, signal }: Deps) {
  /** Each desk's host, by desk id: a chat is answered through the desk it runs on. */
  const hosts = new Map<string, Host>();
  /** Each chat's state, by its thread; a quiet chat has none, but for a refusal the store kept. */
  const chats = new Map<string, ChatState>();
  /** Chats a signal couldn't settle, as bb couldn't be read: the tick settles them. A chat's facts are kept whether or not its settle reads. */
  const unsettled = new Set<string>();
  /** Chats whose last turn the relay closed as failed since it started: Continue goes on from what it holds of them, and from nothing else. */
  const closedFailed = new Set<string>();
  /** Chats bb has started or resumed a desk session for since the relay started: each can show what the relay emits. */
  const sessions = new Set<string>();
  signal.addEventListener("abort", () => {
    chats.clear();
    unsettled.clear();
    closedFailed.clear();
    sessions.clear();
  });
  const inTurn = serialBy<CoordinatorId>();

  // ---- what the chat shows ---------------------------------------------------------------------
  /** Shows `deltas` in the chat; never after the plugin is disposed, when the desk's host is gone. */
  function emit(deskId: string, threadId: string, deltas: readonly Delta[]): void {
    signal.throwIfAborted();
    hostOf(deskId).emit(threadId, deltas);
  }

  function hostOf(deskId: string): Host {
    const host = hosts.get(deskId);
    if (host === undefined) throw new Error(`The desk ${deskId} has no bridge registered.`);
    return host;
  }

  /** Says `text` in a turn of its own: bb shows the chat unread, and pushes it. */
  const ownTurn = (deskId: string, threadId: string, before: readonly Delta[], text: string): void =>
    emit(deskId, threadId, [...before, { kind: "turn.open" }, ...said(newKey(), text), { kind: "turn.boundary", status: "completed" }]);

  /** Whether the chat can show what the relay emits: bb started or resumed its desk session, or it has a turn on record. why both: a session bb started is the relay's to know, and bb restores none from its memory. */
  const canShow = async (chat: Chat): Promise<boolean> => sessions.has(chat.threadId) || (await latestTurnSeq(bb, chat.threadId)) !== null;

  // ---- each chat's turn ------------------------------------------------------------------------
  // why a refusal from the store: Continue declines it after a reload or a restart too, when the relay holds nothing of the chat.
  const stateOf = (chat: Chat): ChatState => chats.get(chat.threadId) ?? { ...QUIET, refused: store.chatRefusal(chat.coordinatorId) };
  const isOpen = (chat: Chat): boolean => stateOf(chat).open;

  /** What holds the chat's turn: the user's message, a question's card, or nothing (chat-turn.ts holderOf). */
  const turnOf = (chat: Chat): ReturnType<typeof holderOf> => holderOf(stateOf(chat));

  /** Keeps the step's state, its refusal in the store too, and whether it closed the turn as failed. */
  function keep(chat: Chat, next: ChatStep): void {
    const { state } = next;
    keepRefusal(chat, state.refused);
    if (next.close?.kind === "failed") closedFailed.add(chat.threadId);
    else if (next.opened) closedFailed.delete(chat.threadId);
    const quiet = !state.open && state.queued.size === 0 && state.blockedBy === null && !state.failing && state.refused === null;
    if (quiet) chats.delete(chat.threadId);
    else chats.set(chat.threadId, state);
  }

  /** Keeps the chat's refusal in the store as it changes, so Continue finds it once the relay has forgotten the chat. */
  function keepRefusal(chat: Chat, refused: Refused | null): void {
    if (refused?.reason !== stateOf(chat).refused?.reason) store.keepChatRefusal(chat.coordinatorId, refused);
  }

  /** Forgets all the relay holds of the chat in `threadId`. */
  function forget(threadId: string): void {
    chats.delete(threadId);
    sessions.delete(threadId);
    unsettled.delete(threadId);
    closedFailed.delete(threadId);
  }

  // ---- finding the manager ----------------------------------------------------------------------
  /** The manager whose chat the thread is; null: the thread is no manager's chat. */
  async function managerOfChat(threadId: string): Promise<CoordinatorId | null> {
    if (store.roleOfThread(threadId) === null) await bind(threadId);
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" ? role.coordinatorId : null;
  }

  /** Whether the thread is the chat its manager has now, with or without a work thread. */
  function isManagersChat(threadId: string): boolean {
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" && store.chatOf(role.coordinatorId)?.threadId === threadId;
  }

  /** The chat whose work thread is `workThreadId`, with its manager; null for any other thread. */
  function chatOfWork(workThreadId: string): { id: CoordinatorId; chat: Chat } | null {
    const role = store.roleOfThread(workThreadId);
    const chat = role?.kind === "coordinator" ? store.chat(role.coordinatorId) : null;
    return role?.kind === "coordinator" && chat?.workThreadId === workThreadId ? { id: role.coordinatorId, chat } : null;
  }

  /** Runs `act` on the manager's chat while it holds the manager's serial path; nothing when it has none. */
  const withChat = <T>(id: CoordinatorId, act: (chat: Chat) => T | Promise<T>, none: T): Promise<T> =>
    inTurn(id, () => {
      const chat = store.chat(id);
      return chat === null ? none : act(chat);
    });

  // ---- work left unwaited for --------------------------------------------------------------------
  /** Work bb's events and the desk's bridge set going without waiting on it: a failure is logged. */
  const unwaited = (work: Promise<unknown>): void =>
    void work.catch((error: unknown) => bb.log.warn(`A manager's chat missed an update; its next message or reply goes on from bb's state, and the tick settles it: ${messageOf(error)}`));

  /** A settle run unwaited for: a chat it couldn't settle is left for the tick. */
  function leftForTick(chatThreadId: string, settling: Promise<void>): void {
    unwaited(settling.catch((error: unknown) => {
      if (!signal.aborted) unsettled.add(chatThreadId);
      throw error;
    }));
  }

  return {
    bb,
    store,
    signal,
    inTurn,
    /** A desk's bridge registered with its host. */
    attach: (deskId: string, host: Host): void => void hosts.set(deskId, host),
    emit,
    hostOf,
    ownTurn,
    canShow,
    stateOf,
    isOpen,
    turnOf,
    keep,
    forget,
    managerOfChat,
    isManagersChat,
    chatOfWork,
    withChat,
    unwaited,
    leftForTick,
    /** bb started or resumed the desk session of the chat in `threadId`: it can show what the relay emits. */
    sessionStarted: (threadId: string): void => void sessions.add(threadId),
    /** A settle of the chat in `threadId` read bb: the tick need not settle it again. */
    settled: (threadId: string): void => void unsettled.delete(threadId),
    /** Whether the relay closed the chat's last turn as failed since it started. */
    closedFailed: (threadId: string): boolean => closedFailed.has(threadId),
    /** bb ended the chat's open turn as interrupted: the relay forgets it. */
    forgetTurn: (threadId: string): void => void chats.delete(threadId),
    /** Every chat the relay holds anything of. */
    held: (): Set<string> => new Set([...chats.keys(), ...unsettled, ...closedFailed, ...sessions]),
    /** Whether the chat has anything open, waiting or standing, or a signal it couldn't settle: the tick settles it. */
    toSettle: (threadId: string): boolean => chats.has(threadId) || unsettled.has(threadId),
    /** Every chat the tick settles. */
    allToSettle: (): Set<string> => new Set([...chats.keys(), ...unsettled]),
  };
}
