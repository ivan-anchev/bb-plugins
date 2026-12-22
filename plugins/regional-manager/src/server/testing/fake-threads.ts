// Tests only: bb's threads as the fake bb keeps them, as strict as bb in what the plugin leans on:
// each thread's turns, requests, messages and asks in one sequence of events, its queue, the
// events it announces, and the desks' threads (fake-bb/desk.ts). The SDK's threads area reads and changes
// them (fake-bb/thread-api.ts); a test drives what happens in them (fake-bb/drive.ts).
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
/** A thread's context use as bb measures it, as far as the plugin reads it. */
type ContextUsage = NonNullable<Awaited<ReturnType<InboxBb["sdk"]["threads"]["context"]>>["usage"]>;
export type SendArgs = Parameters<AgentsBb["sdk"]["threads"]["send"]>[0];
/** A message bb holds queued, as the plugin reads it, with who queued it, which the fake reads as bb does when it dispatches one. */
type QueuedMessage = Awaited<ReturnType<InboxBb["sdk"]["threads"]["queuedMessages"]["list"]>>[number] &
  Awaited<ReturnType<AgentsBb["sdk"]["threads"]["queuedMessages"]["list"]>>[number] &
  Pick<Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["queuedMessages"]["list"]>>[number], "initiator" | "originPluginId">;
/** A row of bb's queue, every thread's: whose thread it waits in, its text; `retryOf`, the request a queued retry re-submits (bb's retry payload); `send`, how a desk thread takes it as bb sends it. */
export type QueueRow = QueuedMessage & { threadId: string; text: string; retryOf?: string; send?: () => Promise<void> };

export type ThreadRef = { id: string; originPluginId: string | null };
/** A turn's request as bb records it (client/turn/requested), with the fields the plugin reads: its id, the request a retry re-submits, who sent it, and the message. */
export type TurnRequest = { requestId: string; retryOfRequestId?: string; initiator: string; senderThreadId: string | null; originPluginId?: string; systemMessageKind?: string; input: PromptInputs };
/** A thread as bb's events carry it: the thread as it is now, which the generic thread event reads the status of. */
export type ThreadNow = ThreadRef & Pick<HolderThread, "status">;
export type InteractionPayload = PluginThreadEventPayloads["interaction.pending"]["interaction"]["payload"];

/** The events the plugin listens to, with the fields it reads. */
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

/** An interaction as bb lists it, with the fields the plugin reads, and how it was settled (null: pending). */
export type FakeAsk = { id: string; status: "pending" | "resolved" | "cancelled" | "interrupted"; origin: AskOrigin; payload: InteractionPayload };

/** Whose ask it is: a provider's own, or a plugin's form, with its renderer. */
export type AskOrigin = { kind: "provider" } | { kind: "plugin"; pluginId: string; rendererId: string };

/** How the plugin settled an ask: an approval denied, a question answered, a provider's request declined, a plugin's form submitted with an answer or cancelled. */
export type AskSettled = { how: "deny"; freeText?: never } | { how: "answer" | "submit"; freeText: string } | { how: "decline" | "cancel"; freeText?: never };

/** The model a thread runs on and its permission mode, as bb reports them for its latest turn. */
export type FakeExecution = { model: string; reasoningLevel: string; serviceTier: string; permissionMode: string };

/**
 * A thread as the fake bb keeps it: what the plugin can list, what it was spawned with, the provider
 * and model bb runs it on (null: bb has no turn of it on record), and the sequence of each of its
 * turns' starts and ends, oldest first.
 */
export type FakeThread = HolderThread & {
  id: string;
  providerId: string;
  environmentId: string | null;
  execution: FakeExecution | null;
  environmentBranchName: string | null;
  environmentHostId: string | null;
  archivedAt: number | null;
  deletedAt: number | null;
  /** The thread bb nests it under (null: none): as spawned, or as the plugin moved it. */
  parentThreadId: string | null;
  /** Its title as bb keeps it (null: none given): spawned with one, or renamed. */
  title: string | null;
  spawnedWith: SpawnArgs;
  /** Whether bb lists it in its sidebar: as spawned, or as the plugin updated it. */
  visibility: "visible" | "hidden";
  turns: number[];
  /** The model and reasoning level each of its turns started on, oldest first, as its provider's session records them. */
  ranOn: { model: string; reasoningLevel: string }[];
  /** Each agent message bb completed in its turns, by its `item/completed` sequence, oldest first; `nested`, a nested agent's, under a tool call. */
  messages: { seq: number; text: string; nested?: true }[];
  /** Each tool call bb completed in its turns, by its `item/completed` sequence, oldest first. */
  tools: number[];
  /** The sequence of each `turn/completed` bb wrote as one of its turns ended, oldest first. */
  ends: number[];
  /** Each of those ends that was a failure, by its sequence, with the reason its turn/completed gives (null: none, as for a Claude Code turn). */
  failedEnds: Map<number, string | null>;
  /** Each provider/error bb wrote as a turn failed, by its sequence, with the detail it gives as bb's reason. */
  errors: { seq: number; detail: string }[];
  /** Background commands its turns left running. As on bb 0.49 (seen live), a stop ends them, idle thread or not. */
  background: number;
  /** When bb made it, and when its newest event came: its spawn, a turn starting, an ask raised or settled. */
  createdAt: number;
  activityAt: number;
  /** Every interaction its provider raised, oldest first, as bb keeps them: pending until settled. */
  asks: FakeAsk[];
  /** Its context use as bb last measured it, after a turn (null: not measured yet, as before its first turn). A test sets it. */
  usage: ContextUsage | null;
  /** Whether its provider compacts its context by hand, as bb asks it to for compactFirst. A test sets it. */
  compacts: boolean;
  /** bb's latest measurement of its context, scoped to the turn it measured; as bb does, only the latest is kept. A turn's end writes one from `usage`. */
  measurement: { seq: number; turnSeq: number; usedTokens: number } | null;
};

/** A spawn's message as bb records it in the thread's first request: every part, a copy. */
export function spawnInput(args: SpawnArgs): TurnRequest["input"] {
  if (args.input === undefined) return [{ type: "text", text: args.prompt, mentions: [] }];
  return structuredClone(args.input);
}

export type FakeThreads = ReturnType<typeof fakeThreads>;

export function fakeThreads({ clock, environments }: { clock: { now: number }; environments: FakeEnvironments }) {
  /** Every thread bb has, by id: as listed, deleted ones too. */
  const byId = new Map<string, FakeThread>();
  /** The metadata each thread was spawned with, by its id. */
  const metadata = new Map<string, Metadata>();
  const counts = { sequence: 0, queued: 0, asked: 0 };
  /** The next seq of bb's one sequence of events, which every thread's turns, requests and messages share. */
  const next = (): number => ++counts.sequence;
  /** The id bb gives the request recorded next: its seq. */
  const nextRequestId = (): string => `creq_${counts.sequence + 1}`;
  const nextQueuedId = (): string => `qm_${++counts.queued}`;
  const nextAskId = (): string => `pint_${++counts.asked}`;
  /** How bb answers the plugin settling an ask: each one it took, and the error it refuses each with instead (null: takes them). */
  const askAnswers: { answered: ({ threadId: string; interactionId: string } & AskSettled)[]; refusal: Error | null } = { answered: [], refusal: null };
  /**
   * Set `failure` to make every delete of a queued message reject with it, leaving the message queued, as when bb can't be reached.
   * Set `lost` to have every delete land and then reject with it, as when bb's answer is lost on the way back; set `deleted` to run as bb deletes one, before it answers.
   */
  const queueDeletes: { failure: Error | null; lost: Error | null; deleted: (() => void) | null } = { failure: null, lost: null, deleted: null };
  const handlers: Partial<Handlers> = {};
  // why a generic function: it keeps each event's handlers typed by that event.
  const handlersOf = <E extends FakeEventName>(event: E): Handlers[E] => (handlers[event] ??= []);
  /** bb's queued messages, every thread's, oldest first. */
  const queue: QueueRow[] = [];
  /**
   * Each thread's turns as bb records them requested (client/turn/requested), oldest first: who
   * asked (the thread that sent it, null: none), and the message. As bb does, each is numbered in
   * the thread's one sequence of events, which its turns' starts share.
   */
  const turnRequests = new Map<string, { seq: number; data: TurnRequest }[]>();
  /**
   * bb records a turn of the thread requested by a message: one a person typed or a plugin spawned
   * with (`senderThreadId` null), or one another thread sent; with the plugin that sent it, as bb
   * names it (`by` "plugin"), none for a person's or another thread's own; `agentOnly`, a message the
   * thread shows nobody, as the plugin's wakes are.
   */
  function requestTurn(threadId: string, text: string, senderThreadId: string | null, by: "user" | "plugin" = "user", agentOnly = false): number {
    return recordRequest(threadId, { requestId: nextRequestId(), initiator: senderThreadId === null ? "user" : "agent", senderThreadId, ...(by === "plugin" ? { originPluginId: PLUGIN_ID } : {}), input: [{ type: "text", text, mentions: [], ...(agentOnly ? { visibility: "agent-only" as const } : {}) }] });
  }
  /** Records the request, and returns its seq. */
  const recordRequest = (threadId: string, data: TurnRequest): number => {
    const seq = next();
    turnRequests.set(threadId, [...(turnRequests.get(threadId) ?? []), { seq, data }]);
    return seq;
  };
  /**
   * As bb's Retry does for a failed turn whose message the provider took: a new request, from bb
   * itself, that asks the provider to continue, naming the request the chain started from.
   */
  function retryTurn(threadId: string, original: string): void {
    recordRequest(threadId, { requestId: nextRequestId(), retryOfRequestId: original, initiator: "system", senderThreadId: null, input: [{ type: "text", text: "Please continue.", mentions: [], visibility: "agent-only" }] });
  }
  /** The request a retry of the thread's failed turn re-submits: the one its chain started from, as bb names it. */
  function originalOfFailed(threadId: string): string {
    const last = turnRequests.get(threadId)?.at(-1)?.data;
    if (last === undefined) throw bbHttpError(409, "invalid_request", `Thread ${threadId} failed before it dispatched a turn, so there is nothing to retry.`);
    return last.retryOfRequestId ?? last.requestId;
  }
  /**
   * bb sends a queued message: it leaves the queue, its turn is requested (a retry's as bb's own
   * request, naming the one it re-submits) and starts, and only then does bb announce it dispatched
   * (`silently`: the announcement is missed, as during a reload). `steer`: as bb does for a message
   * sent now while a turn runs (seen live, bb 0.52), its request joins that turn, and no turn starts.
   */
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
  /**
   * bb deletes a queued message and announces it cancelled. As bb does (deleteQueuedThreadMessage),
   * one it has claimed is deleted too; one that already left the queue fails.
   */
  async function removeQueued(queuedMessageId: string): Promise<void> {
    const entry = queue.find((each) => each.id === queuedMessageId);
    if (entry === undefined) throw bbHttpError(404, "invalid_request", "Queued message not found");
    queue.splice(queue.indexOf(entry), 1);
    queueDeletes.deleted?.();
    await emit("message.cancelled", { entry: { id: queuedMessageId, threadId: entry.threadId } });
  }
  /**
   * As bb does for a spawn scheduled for later, the thread waits idle, its spawn's message a
   * scheduled row in its queue, the plugin's, which `dispatch` sends as its time comes.
   */
  function scheduleSpawnMessage(thread: FakeThread, args: SpawnArgs): void {
    if (thread.status !== "error") thread.status = "idle";
    queueScheduled(thread.id, spawnInput(args), null);
  }
  /** A spawn's message scheduled for later, as a row in the thread's queue; `send`: how a desk thread takes it as bb sends it (null: as any other thread does). */
  function queueScheduled(threadId: string, content: PromptInputs, send: (() => Promise<void>) | null): void {
    const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    queue.push({ id: nextQueuedId(), state: "scheduled", failureReason: null, initiator: "user", senderThreadId: null, originPluginId: PLUGIN_ID, content, threadId, text, ...(send === null ? {} : { send }) });
  }
  /** Every message that reached a thread and started its turn: sent at once, or dispatched from the queue. */
  const delivered: { threadId: string; text: string }[] = [];
  /** Each desk thread's turn/input/accepted events, by their sequence, oldest first. */
  const acceptances = new Map<string, number[]>();
  /** Each desk thread's client/turn/rejected events, oldest first: its sequence, and the request bb refused. */
  const rejections = new Map<string, { seq: number; requestId: string }[]>();
  /** bb's side of the plugin's desks: a desk thread's turns open and end as its desk says, as bb keeps them. */
  const desks = fakeDesks({
    opened: (threadId) => startTurn(fakeThread(threadId)),
    ended: (threadId) => endTurn(fakeThread(threadId), null),
    requested: recordRequest,
    // As bb does, a desk's message is an item/completed event of its chat, which the message's link names by its seq.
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

  /**
   * Each thread's final answer in each turn that ended, by the turn's sequence (null: it gave none),
   * as bb assembles a thread's output from its latest turn.
   */
  const finalAnswers = new Map<string, Map<number, string | null>>();

  /**
   * The thread goes idle, its latest turn, if it had one, ending with `answer` as its final answer, as
   * bb keeps it for the thread's output. As bb does, a turn's end is written once, as `turn/completed`.
   */
  function endTurn(thread: FakeThread, answer: string | null): void {
    thread.status = "idle";
    const turn = thread.turns.at(-1);
    if (turn === undefined) return;
    // As codex does, a turn is measured as it ends, before bb writes its turn/completed.
    if (thread.usage !== null && (thread.ends.at(-1) ?? 0) < turn) thread.measurement = { seq: next(), turnSeq: turn, usedTokens: thread.usage.usedTokens };
    finalAnswers.set(thread.id, new Map(finalAnswers.get(thread.id)).set(turn, answer));
    if ((thread.ends.at(-1) ?? 0) >= turn) return;
    // As bb does, a turn's final answer is its last agent message's item/completed, written before its turn/completed.
    if (answer !== null) thread.messages.push({ seq: next(), text: answer });
    thread.ends.push(next());
  }

  /** What bb gives as the thread's output: its latest turn's final answer; null while that turn hasn't given one. */
  const outputOf = (threadId: string): string | null => {
    const turn = fakeThread(threadId).turns.at(-1);
    return turn === undefined ? null : (finalAnswers.get(threadId)?.get(turn) ?? null);
  };

  /**
   * As bb does for a send with compactFirst: it refuses one its provider can't compact, or one not
   * idle or errored, before taking anything, and otherwise starts the /compact turn, behind which
   * the message queues (bb-app 0.50.1 compactThreadContext).
   */
  function compactFirst(thread: FakeThread): void {
    if (!thread.compacts) throw bbHttpError(409, "invalid_request", `Provider "${thread.providerId}" does not support manual context compaction`);
    if (thread.status !== "idle" && thread.status !== "error") throw bbHttpError(409, "invalid_request", "Context can only be compacted while the thread is idle or errored");
    requestTurn(thread.id, "/compact", null);
    startTurn(thread);
    delivered.push({ threadId: thread.id, text: "/compact" });
  }

  /** A new turn starts in the thread, as when someone sends it a message. */
  function startTurn(thread: FakeThread): void {
    thread.status = "active";
    thread.activityAt = clock.now;
    thread.turns.push(next());
    if (thread.execution !== null) thread.ranOn.push({ model: thread.execution.model, reasoningLevel: thread.execution.reasoningLevel });
  }

  /**
   * bb settles a pending ask as the plugin answered it, unless it refuses (see askAnswers). As bb
   * does, it takes each kind's own answer only: a deny for an approval, an answer to each question
   * for a question, a value for a provider's own request, and a submitted value or a cancel only for a plugin's ask.
   */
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

  /** As bb does, deleting a thread with children takes a confirmation, and deletes its tree (treeOf), its children and the threads it owns, hidden ones included, each deleted thread announced. */
  async function deleteTree(threadId: string, childThreadsConfirmed: boolean): Promise<void> {
    const thread = fakeThread(threadId);
    if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
    const children = [...byId.values()].some((child) => child.parentThreadId === threadId && child.deletedAt === null);
    if (children && !childThreadsConfirmed) throw bbHttpError(409, "child_threads_confirmation_required", "Deleting this thread deletes its child threads too.");
    const tree = treeOf(threadId).filter((id) => fakeThread(id).deletedAt === null);
    for (const id of tree) fakeThread(id).deletedAt = clock.now;
    for (const id of tree) await emit("thread.deleted", { thread: ref(id) });
  }

  /** As bb does (ensureThreadIsWritable), a message to a deleted or archived thread is refused before it is taken. */
  function refuseUnwritable(threadId: string): void {
    const thread = fakeThread(threadId);
    if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
    if (thread.archivedAt !== null) throw bbHttpError(409, "thread_not_writable", "Thread is archived");
  }

  /** The thread and every thread below it, as bb's archive and delete walk them: its children and the threads it owns, hidden ones included, the thread first. */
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

  /**
   * As bb does, archiving a thread archives its tree (treeOf), each archived thread announced; and
   * archiving the last live thread of a sandbox destroys it within seconds (SH5), while a worktree
   * stays a few minutes (SH1).
   */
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

  /**
   * bb provisions a new thread's environment: it cuts the thread's branch from its base as the
   * repository has it now (a worktree of the default branch from origin's), and checks it out; or, for a base it can't resolve, fails the thread, with
   * no environment and no branch, announcing that after the spawn answered (bb-facts P1b(b), P2a;
   * seen live in issue 06).
   */
  function provision(thread: FakeThread): void {
    const made = environments.provision(thread.id, thread.spawnedWith.environment);
    if ("error" in made) {
      thread.status = "error";
      setTimeout(() => void emit("thread.failed", { thread: ref(thread.id), error: `thread_provisioning_failed: ${made.error}` }), 0);
      return;
    }
    Object.assign(thread, made);
  }

  /** The thread's turn ends, bb announces it with its last answer, and what the plugin started on hearing it, without waiting for it, has run. */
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
    /** Forgets every handler, as a reload of the plugin does. */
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
