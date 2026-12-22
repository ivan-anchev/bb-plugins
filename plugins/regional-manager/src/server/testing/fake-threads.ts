import type { BbPluginApi, PluginThreadEventPayloads } from "@get-bb/plugin-sdk";
import type { PromptInputs } from "../../model/chat/prompt-input.ts";
import type { HolderThread } from "../../model/issue/status.ts";
import type { createAgents } from "../agents/agents.ts";
import type { createInbox } from "../inbox/inbox.ts";
import type { createSpawner } from "../spawn.ts";
import { bbHttpError, settled } from "./helpers.ts";
import { fakeDesks } from "./fake-bb/desk.ts";
import type { FakeEnvironments } from "./fake-bb/environments.ts";

export const PLUGIN_ID = "regional-manager";

type SpawnBb = Parameters<typeof createSpawner>[0];
type AgentsBb = Parameters<typeof createAgents>[0]["bb"];
type InboxBb = Parameters<typeof createInbox>[0]["bb"];

export type Metadata = Awaited<ReturnType<SpawnBb["sdk"]["threads"]["getPluginMetadata"]>>;
export type SpawnArgs = Parameters<SpawnBb["sdk"]["threads"]["spawn"]>[0];
type ContextUsage = NonNullable<Awaited<ReturnType<InboxBb["sdk"]["threads"]["context"]>>["usage"]>;
export type SendArgs = Parameters<AgentsBb["sdk"]["threads"]["send"]>[0];
type QueuedMessage = Awaited<ReturnType<InboxBb["sdk"]["threads"]["queuedMessages"]["list"]>>[number] &
  Awaited<ReturnType<AgentsBb["sdk"]["threads"]["queuedMessages"]["list"]>>[number] &
  Pick<Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["queuedMessages"]["list"]>>[number], "initiator" | "originPluginId">;
export type QueueRow = QueuedMessage & { threadId: string; text: string; retryOf?: string; send?: () => Promise<void> };

export type ThreadRef = { id: string; originPluginId: string | null };
export type TurnRequest = { requestId: string; retryOfRequestId?: string; initiator: string; senderThreadId: string | null; originPluginId?: string; systemMessageKind?: string; input: PromptInputs };
export type ThreadNow = ThreadRef & Pick<HolderThread, "status">;
export type InteractionPayload = PluginThreadEventPayloads["interaction.pending"]["interaction"]["payload"];

export type FakeEvents = {
  "thread.created": { thread: ThreadRef };
  "thread.active": { thread: ThreadRef };
  "thread.idle": { thread: ThreadRef & { environmentId: string | null }; lastAssistantText: string | null };
  "thread.failed": { thread: ThreadRef; error: string | null };
  "thread.archived": { thread: ThreadRef };
  "thread.unarchived": { thread: ThreadRef };
  "thread.deleted": { thread: ThreadRef };
  "interaction.pending": { thread: ThreadRef; interaction: { payload: InteractionPayload } };
  "experimental_thread.events": { thread: ThreadNow };
  "message.dispatched": { entry: { id: string; threadId: string } };
  "message.cancelled": { entry: { id: string; threadId: string } };
};
export type FakeEventName = keyof FakeEvents;
type Handlers = { [E in FakeEventName]: ((payload: FakeEvents[E]) => void | Promise<void>)[] };

export type FakeAsk = { id: string; status: "pending" | "resolved" | "cancelled" | "interrupted"; origin: AskOrigin; payload: InteractionPayload };

export type AskOrigin = { kind: "provider" } | { kind: "plugin"; pluginId: string; rendererId: string };

export type AskSettled = { how: "deny"; freeText?: never } | { how: "answer" | "submit"; freeText: string } | { how: "decline" | "cancel"; freeText?: never };

export type FakeExecution = { model: string; reasoningLevel: string; serviceTier: string; permissionMode: string };

export type FakeThread = HolderThread & {
  id: string;
  providerId: string;
  environmentId: string | null;
  execution: FakeExecution | null;
  environmentBranchName: string | null;
  environmentHostId: string | null;
  archivedAt: number | null;
  deletedAt: number | null;
  parentThreadId: string | null;
  title: string | null;
  spawnedWith: SpawnArgs;
  visibility: "visible" | "hidden";
  turns: number[];
  ranOn: { model: string; reasoningLevel: string }[];
  messages: { seq: number; text: string; nested?: true }[];
  tools: number[];
  ends: number[];
  failedEnds: Map<number, string | null>;
  errors: { seq: number; detail: string }[];
  background: number;
  createdAt: number;
  activityAt: number;
  asks: FakeAsk[];
  usage: ContextUsage | null;
  compacts: boolean;
  inSession: boolean;
  contextStarts: number[];
  compactionItems: number[];
  measurement: { seq: number; turnSeq: number; usedTokens: number } | null;
};

export function spawnInput(args: SpawnArgs): TurnRequest["input"] {
  if (args.input === undefined) return [{ type: "text", text: args.prompt, mentions: [] }];
  return structuredClone(args.input);
}

export type FakeThreads = ReturnType<typeof fakeThreads>;

export function fakeThreads({ clock, environments }: { clock: { now: number }; environments: FakeEnvironments }) {
  const byId = new Map<string, FakeThread>();
  const metadata = new Map<string, Metadata>();
  const counts = { sequence: 0, queued: 0, asked: 0 };
  const next = (): number => ++counts.sequence;
  const nextRequestId = (): string => `creq_${counts.sequence + 1}`;
  const nextQueuedId = (): string => `qm_${++counts.queued}`;
  const nextAskId = (): string => `pint_${++counts.asked}`;
  const askAnswers: { answered: ({ threadId: string; interactionId: string } & AskSettled)[]; refusal: Error | null } = { answered: [], refusal: null };
  const queueDeletes: { failure: Error | null; lost: Error | null; deleted: (() => void) | null } = { failure: null, lost: null, deleted: null };
  const handlers: Partial<Handlers> = {};
  const handlersOf = <E extends FakeEventName>(event: E): Handlers[E] => (handlers[event] ??= []);
  const queue: QueueRow[] = [];
  const turnRequests = new Map<string, { seq: number; data: TurnRequest }[]>();
  function requestTurn(threadId: string, text: string, senderThreadId: string | null, by: "user" | "plugin" = "user", agentOnly = false): number {
    return recordRequest(threadId, { requestId: nextRequestId(), initiator: senderThreadId === null ? "user" : "agent", senderThreadId, ...(by === "plugin" ? { originPluginId: PLUGIN_ID } : {}), input: [{ type: "text", text, mentions: [], ...(agentOnly ? { visibility: "agent-only" as const } : {}) }] });
  }
  const recordRequest = (threadId: string, data: TurnRequest): number => {
    const seq = next();
    turnRequests.set(threadId, [...(turnRequests.get(threadId) ?? []), { seq, data }]);
    return seq;
  };
  function retryTurn(threadId: string, original: string): void {
    recordRequest(threadId, { requestId: nextRequestId(), retryOfRequestId: original, initiator: "system", senderThreadId: null, input: [{ type: "text", text: "Please continue.", mentions: [], visibility: "agent-only" }] });
  }
  function originalOfFailed(threadId: string): string {
    const last = turnRequests.get(threadId)?.at(-1)?.data;
    if (last === undefined) throw bbHttpError(409, "invalid_request", `Thread ${threadId} failed before it dispatched a turn, so there is nothing to retry.`);
    return last.retryOfRequestId ?? last.requestId;
  }
  async function dispatchQueued(entry: (typeof queue)[number], silently = false, steer = false): Promise<void> {
    queue.splice(queue.indexOf(entry), 1);
    if (entry.send !== undefined) {
      await entry.send();
      delivered.push({ threadId: entry.threadId, text: entry.text });
      if (!silently) await emit("message.dispatched", { entry: { id: entry.id, threadId: entry.threadId } });
      return;
    }
    if (entry.retryOf !== undefined) retryTurn(entry.threadId, entry.retryOf);
    else requestTurn(entry.threadId, entry.text, entry.senderThreadId, entry.originPluginId === PLUGIN_ID ? "plugin" : "user", entry.content.every((part) => part.type === "text" && part.visibility === "agent-only"));
    if (steer && fakeThread(entry.threadId).status !== "active") throw new Error(`Only a running turn takes a steer, and ${entry.threadId} is ${fakeThread(entry.threadId).status}`);
    if (!steer) startTurn(fakeThread(entry.threadId));
    delivered.push({ threadId: entry.threadId, text: entry.text });
    if (!silently) await emit("message.dispatched", { entry: { id: entry.id, threadId: entry.threadId } });
  }
  async function removeQueued(queuedMessageId: string): Promise<void> {
    const entry = queue.find((each) => each.id === queuedMessageId);
    if (entry === undefined) throw bbHttpError(404, "invalid_request", "Queued message not found");
    queue.splice(queue.indexOf(entry), 1);
    queueDeletes.deleted?.();
    await emit("message.cancelled", { entry: { id: queuedMessageId, threadId: entry.threadId } });
  }
  function scheduleSpawnMessage(thread: FakeThread, args: SpawnArgs): void {
    if (thread.status !== "error") thread.status = "idle";
    queueScheduled(thread.id, spawnInput(args), null);
  }
  function queueScheduled(threadId: string, content: PromptInputs, send: (() => Promise<void>) | null): void {
    const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    queue.push({ id: nextQueuedId(), state: "scheduled", failureReason: null, initiator: "user", senderThreadId: null, originPluginId: PLUGIN_ID, content, threadId, text, ...(send === null ? {} : { send }) });
  }
  const delivered: { threadId: string; text: string }[] = [];
  const acceptances = new Map<string, number[]>();
  const rejections = new Map<string, { seq: number; requestId: string }[]>();
  const desks = fakeDesks({
    opened: (threadId) => startTurn(fakeThread(threadId)),
    ended: (threadId) => endTurn(fakeThread(threadId), null),
    requested: recordRequest,
    drew(threadId, text) {
      const seq = next();
      fakeThread(threadId).messages.push({ seq, text });
      return seq;
    },
    accepted: (threadId) => void acceptances.set(threadId, [...(acceptances.get(threadId) ?? []), next()]),
    rejected: (threadId, requestId) => void rejections.set(threadId, [...(rejections.get(threadId) ?? []), { seq: next(), requestId }]),
    writable: refuseUnwritable,
    carded(threadId, payload) {
      const thread = fakeThread(threadId);
      const id = nextAskId();
      thread.asks.push({ id, status: "pending", origin: { kind: "provider" }, payload });
      thread.hasPendingInteraction = true;
      thread.activityAt = clock.now;
      void emit("interaction.pending", { thread: ref(threadId), interaction: { payload } });
      return id;
    },
    cardEnded(threadId, interactionId, status) {
      const thread = fakeThread(threadId);
      const ask = thread.asks.find(({ id }) => id === interactionId);
      if (ask !== undefined) ask.status = status;
      thread.hasPendingInteraction = thread.asks.some((each) => each.status === "pending");
    },
    pendingCards: (threadId) => fakeThread(threadId).asks.filter(({ status }) => status === "pending").map(({ id, payload }) => ({ id, payload: structuredClone(payload) })),
  });

  function fakeThread(threadId: string): FakeThread {
    const thread = byId.get(threadId);
    if (thread === undefined) throw new Error(`No thread ${threadId}`);
    return thread;
  }

  function environmentOf(threadId: string): string {
    const { environmentId } = fakeThread(threadId);
    if (environmentId === null) throw new Error(`bb provisioned no environment for ${threadId}`);
    return environmentId;
  }

  const finalAnswers = new Map<string, Map<number, string | null>>();

  function endTurn(thread: FakeThread, answer: string | null): void {
    thread.status = "idle";
    const turn = thread.turns.at(-1);
    if (turn === undefined) return;
    if (thread.usage !== null && (thread.ends.at(-1) ?? 0) < turn) thread.measurement = { seq: next(), turnSeq: turn, usedTokens: thread.usage.usedTokens };
    finalAnswers.set(thread.id, new Map(finalAnswers.get(thread.id)).set(turn, answer));
    if ((thread.ends.at(-1) ?? 0) >= turn) return;
    if (answer !== null) thread.messages.push({ seq: next(), text: answer });
    thread.ends.push(next());
  }

  const outputOf = (threadId: string): string | null => {
    const turn = fakeThread(threadId).turns.at(-1);
    return turn === undefined ? null : (finalAnswers.get(threadId)?.get(turn) ?? null);
  };

  function compactFirst(thread: FakeThread): void {
    if (!thread.compacts) throw bbHttpError(409, "invalid_request", `Provider "${thread.providerId}" does not support manual context compaction`);
    if (thread.status !== "idle" && thread.status !== "error") throw bbHttpError(409, "invalid_request", "Context can only be compacted while the thread is idle or errored");
    requestTurn(thread.id, "/compact", null);
    startTurn(thread);
    thread.contextStarts.push(next());
    delivered.push({ threadId: thread.id, text: "/compact" });
  }

  function compactContext(threadId: string, reported: "event" | "item" = "event"): void {
    const thread = fakeThread(threadId);
    (reported === "event" ? thread.contextStarts : thread.compactionItems).push(next());
  }

  const latestSeq = (): number => counts.sequence;

  function endSession(threadId: string): void {
    fakeThread(threadId).inSession = false;
  }

  function startTurn(thread: FakeThread): void {
    thread.status = "active";
    thread.activityAt = clock.now;
    if (!thread.inSession) thread.contextStarts.push(next());
    thread.inSession = true;
    thread.turns.push(next());
    if (thread.execution !== null) thread.ranOn.push({ model: thread.execution.model, reasoningLevel: thread.execution.reasoningLevel });
  }

  function settleAsk(threadId: string, interactionId: string, settled: AskSettled): FakeAsk {
    const thread = fakeThread(threadId);
    const ask = thread.asks.find(({ id }) => id === interactionId);
    if (ask?.status !== "pending") throw bbHttpError(409, "interaction_not_pending", "Interaction is not pending");
    const { kind } = ask.payload;
    const takes = kind === "approval" ? ["deny"] : kind === "user_question" ? ["answer"] : kind === "plugin" ? ["submit", "cancel"] : ["decline"];
    if (!takes.includes(settled.how)) throw bbHttpError(400, "invalid_request", settled.how === "cancel" ? "Plugin interaction expected" : `A ${ask.payload.kind} interaction takes no ${settled.how}`);
    if (askAnswers.refusal !== null) throw askAnswers.refusal;
    askAnswers.answered.push({ threadId, interactionId, ...settled });
    ask.status = settled.how === "cancel" ? "cancelled" : "resolved";
    thread.hasPendingInteraction = thread.asks.some(({ status }) => status === "pending");
    thread.activityAt = clock.now;
    return ask;
  }

  async function deleteTree(threadId: string, childThreadsConfirmed: boolean): Promise<void> {
    const thread = fakeThread(threadId);
    if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
    const children = [...byId.values()].some((child) => child.parentThreadId === threadId && child.deletedAt === null);
    if (children && !childThreadsConfirmed) throw bbHttpError(409, "child_threads_confirmation_required", "Deleting this thread deletes its child threads too.");
    const tree = treeOf(threadId).filter((id) => fakeThread(id).deletedAt === null);
    for (const id of tree) fakeThread(id).deletedAt = clock.now;
    for (const id of tree) await emit("thread.deleted", { thread: ref(id) });
  }

  function refuseUnwritable(threadId: string): void {
    const thread = fakeThread(threadId);
    if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
    if (thread.archivedAt !== null) throw bbHttpError(409, "thread_not_writable", "Thread is archived");
  }

  function treeOf(threadId: string): string[] {
    const tree = [threadId];
    for (let at = 0; at < tree.length; at++) {
      const parent = tree[at];
      for (const thread of byId.values()) {
        if (tree.includes(thread.id)) continue;
        if (thread.parentThreadId === parent || thread.spawnedWith.lifecycleOwnerThreadId === parent) tree.push(thread.id);
      }
    }
    return tree;
  }

  async function archiveTree(threadId: string): Promise<void> {
    const archived = treeOf(threadId).map(fakeThread).filter((thread) => thread.archivedAt === null && thread.deletedAt === null);
    for (const thread of archived) thread.archivedAt = Date.now();
    for (const { environmentId } of archived) {
      if (environmentId === null) continue;
      const lives = [...byId.values()].some((other) => other.environmentId === environmentId && other.archivedAt === null && other.deletedAt === null);
      if (!lives) environments.lastThreadArchived(environmentId);
    }
    for (const { id } of archived) await emit("thread.archived", { thread: ref(id) });
  }

  async function emit<E extends FakeEventName>(event: E, payload: FakeEvents[E]): Promise<void> {
    for (const handler of handlersOf(event)) await handler(payload);
  }

  function provision(thread: FakeThread): void {
    const made = environments.provision(thread.id, thread.spawnedWith.environment);
    if ("error" in made) {
      thread.status = "error";
      setTimeout(() => void emit("thread.failed", { thread: ref(thread.id), error: `thread_provisioning_failed: ${made.error}` }), 0);
      return;
    }
    Object.assign(thread, made);
  }

  async function idle(threadId: string, lastAssistantText: string | null): Promise<void> {
    const thread = fakeThread(threadId);
    endTurn(thread, lastAssistantText);
    await emit("thread.idle", { thread: { ...ref(threadId), environmentId: thread.environmentId }, lastAssistantText });
    await settled();
  }

  const ref = (threadId: string): ThreadNow => ({ id: threadId, originPluginId: PLUGIN_ID, status: fakeThread(threadId).status });

  const threadNow = (threadId: string): Promise<void> => emit("experimental_thread.events", { thread: ref(threadId) });

  async function starting(threadId: string): Promise<void> {
    const thread = fakeThread(threadId);
    startTurn(thread);
    thread.status = "starting";
    await threadNow(threadId);
  }

  async function active(threadId: string): Promise<void> {
    fakeThread(threadId).status = "active";
    await emit("thread.active", { thread: ref(threadId) });
  }

  return {
    clock,
    byId,
    metadata,
    queue,
    turnRequests,
    delivered,
    acceptances,
    rejections,
    askAnswers,
    queueDeletes,
    desks,
    next,
    nextRequestId,
    nextQueuedId,
    nextAskId,
    on<E extends FakeEventName>(event: E, handler: (payload: FakeEvents[E]) => void | Promise<void>): void {
      handlersOf(event).push(handler);
    },
    clearHandlers(): void {
      for (const registered of Object.values(handlers)) registered.length = 0;
    },
    emit,
    fakeThread,
    environmentOf,
    requestTurn,
    recordRequest,
    retryTurn,
    originalOfFailed,
    dispatchQueued,
    removeQueued,
    scheduleSpawnMessage,
    queueScheduled,
    startTurn,
    endTurn,
    outputOf,
    compactFirst,
    compactContext,
    latestSeq,
    endSession,
    settleAsk,
    deleteTree,
    archiveTree,
    provision,
    ref,
    threadNow,
    starting,
    active,
    idle,
  };
}
