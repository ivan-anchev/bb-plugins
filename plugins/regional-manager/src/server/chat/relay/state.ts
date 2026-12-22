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
type Sent = { delivery: "sent"; messageSequence: number | null } | { delivery: "queued"; queuedMessage: { id: string } };
export type RowEvent = { entry: { id: string; threadId: string } };

export type RelayBb = WorkBb & {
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
  bind(threadId: string): Promise<void>;
  signal: AbortSignal;
};

export type RelayState = ReturnType<typeof createRelayState>;

export function createRelayState({ bb, store, bind, signal }: Deps) {
  const hosts = new Map<string, Host>();
  const chats = new Map<string, ChatState>();
  const unsettled = new Set<string>();
  const closedFailed = new Set<string>();
  const sessions = new Set<string>();
  signal.addEventListener("abort", () => {
    chats.clear();
    unsettled.clear();
    closedFailed.clear();
    sessions.clear();
  });
  const inTurn = serialBy<CoordinatorId>();

  function emit(deskId: string, threadId: string, deltas: readonly Delta[]): void {
    signal.throwIfAborted();
    hostOf(deskId).emit(threadId, deltas);
  }

  function hostOf(deskId: string): Host {
    const host = hosts.get(deskId);
    if (host === undefined) throw new Error(`The desk ${deskId} has no bridge registered.`);
    return host;
  }

  const ownTurn = (deskId: string, threadId: string, before: readonly Delta[], text: string): void =>
    emit(deskId, threadId, [...before, { kind: "turn.open" }, ...said(newKey(), text), { kind: "turn.boundary", status: "completed" }]);

  const hasProviderSession = async (chat: Chat): Promise<boolean> => sessions.has(chat.threadId) || (await latestTurnSeq(bb, chat.threadId)) !== null;

  const stateOf = (chat: Chat): ChatState => chats.get(chat.threadId) ?? { ...QUIET, refused: store.chatRefusal(chat.coordinatorId) };
  const isOpen = (chat: Chat): boolean => stateOf(chat).open;

  const turnOf = (chat: Chat): ReturnType<typeof holderOf> => holderOf(stateOf(chat));

  function keep(chat: Chat, next: ChatStep): void {
    const { state } = next;
    keepRefusal(chat, state.refused);
    if (next.close?.kind === "failed") closedFailed.add(chat.threadId);
    else if (next.opened) closedFailed.delete(chat.threadId);
    const quiet = !state.open && state.queued.size === 0 && state.blockedBy === null && !state.failing && state.refused === null;
    if (quiet) chats.delete(chat.threadId);
    else chats.set(chat.threadId, state);
  }

  function keepRefusal(chat: Chat, refused: Refused | null): void {
    if (refused?.reason !== stateOf(chat).refused?.reason) store.keepChatRefusal(chat.coordinatorId, refused);
  }

  function forget(threadId: string): void {
    chats.delete(threadId);
    sessions.delete(threadId);
    unsettled.delete(threadId);
    closedFailed.delete(threadId);
  }

  async function managerOfChat(threadId: string): Promise<CoordinatorId | null> {
    if (store.roleOfThread(threadId) === null) await bind(threadId);
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" ? role.coordinatorId : null;
  }

  function isManagersChat(threadId: string): boolean {
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" && store.chatOf(role.coordinatorId)?.threadId === threadId;
  }

  function chatOfWork(workThreadId: string): { id: CoordinatorId; chat: Chat } | null {
    const role = store.roleOfThread(workThreadId);
    const chat = role?.kind === "coordinator" ? store.chat(role.coordinatorId) : null;
    return role?.kind === "coordinator" && chat?.workThreadId === workThreadId ? { id: role.coordinatorId, chat } : null;
  }

  const withChat = <T>(id: CoordinatorId, act: (chat: Chat) => T | Promise<T>, none: T): Promise<T> =>
    inTurn(id, () => {
      const chat = store.chat(id);
      return chat === null ? none : act(chat);
    });

  const unwaited = (work: Promise<unknown>): void =>
    void work.catch((error: unknown) => bb.log.warn(`A manager's chat missed an update; its next message or reply goes on from bb's state, and the tick settles it: ${messageOf(error)}`));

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
    attach: (deskId: string, host: Host): void => void hosts.set(deskId, host),
    emit,
    hostOf,
    ownTurn,
    hasProviderSession,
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
    sessionStarted: (threadId: string): void => void sessions.add(threadId),
    settled: (threadId: string): void => void unsettled.delete(threadId),
    closedFailed: (threadId: string): boolean => closedFailed.has(threadId),
    forgetTurn: (threadId: string): void => void chats.delete(threadId),
    held: (): Set<string> => new Set([...chats.keys(), ...unsettled, ...closedFailed, ...sessions]),
    toSettle: (threadId: string): boolean => chats.has(threadId) || unsettled.has(threadId),
    allToSettle: (): Set<string> => new Set([...chats.keys(), ...unsettled]),
  };
}
