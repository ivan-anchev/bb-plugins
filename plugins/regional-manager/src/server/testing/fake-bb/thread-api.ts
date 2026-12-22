import { pendingInteractionResolutionSchema } from "@get-bb/plugin-sdk/provider-bridge";
import { z } from "zod";
import type { createAgents } from "../../agents/agents.ts";
import type { TurnsBb } from "../../agents/threads.ts";
import { attachmentCopier } from "../../attachments/copy-in.ts";
import type { createChats } from "../../chat/lifecycle/chats.ts";
import type { createRelay } from "../../chat/relay/relay.ts";
import type { createInbox } from "../../inbox/inbox.ts";
import type { createIssues } from "../../issues/issues.ts";
import type { managerHandlers } from "../../manager/manager-rpc.ts";
import type { settingsHandlers } from "../../manager/settings-rpc.ts";
import type { createSpawner } from "../../spawn.ts";
import type { createVerify } from "../../verify/verify.ts";
import type { createPrWatch } from "../../watch/pr-watch.ts";
import { bbHttpError } from "../helpers.ts";
import { runsOn, type FakeCatalog } from "./catalog.ts";
import { LOCAL_HOST, type FakeEnvironments } from "./environments.ts";
import { PLUGIN_ID, spawnInput, type FakeThread, type FakeThreads, type QueueRow, type SendArgs, type SpawnArgs } from "../fake-threads.ts";

type SpawnBb = Parameters<typeof createSpawner>[0];
type AgentsBb = Parameters<typeof createAgents>[0]["bb"];
type InboxBb = Parameters<typeof createInbox>[0]["bb"];
type IssuesBb = Parameters<typeof createIssues>[0]["bb"];
type VerifyBb = Parameters<typeof createVerify>[0]["bb"];
type PrWatchBb = Parameters<typeof createPrWatch>[0]["bb"];
type ManagerBb = Parameters<typeof managerHandlers>[0]["bb"];
type SettingsBb = Parameters<typeof settingsHandlers>[0]["bb"];
type RelayBb = Parameters<typeof createRelay>[0]["bb"];
type Delivery = Awaited<ReturnType<RelayBb["sdk"]["threads"]["send"]>>;
type ThreadUpdate = { threadId: string; title?: string | null; visibility?: "visible" | "hidden"; parentThreadId?: string | null; model?: string | null; reasoningLevel?: string | null };

export type SpawnBehaviour = { created: boolean; answer: "thread" | "lost" | "refused" };

const READ_CAP = 8 * 1024 * 1024;

export type SendFailure = { threadId: string; error: Error; taken: boolean };

export type StopBehaviour = "idle" | "stopping";

type Deps = { world: FakeThreads; catalog: FakeCatalog; environments: FakeEnvironments; clock: { now: number }; spawns: SpawnBehaviour; stops: StopBehaviour };

export function fakeThreadsApi({ world, catalog, environments, clock, spawns, stops }: Deps) {
  const { byId, metadata, queue, delivered, turnRequests, acceptances, rejections, desks, queueDeletes, fakeThread, requestTurn, recordRequest, retryTurn, originalOfFailed, removeQueued, startTurn, endTurn, settleAsk, archiveTree, deleteTree, emit, ref, provision, scheduleSpawnMessage, queueScheduled, outputOf, compactFirst } = world;
  const { provisioning } = environments;
  const environmentRecords = environments.records;
  const behaviour = { ...spawns };
  const sends: { failure: SendFailure | null; pending: Promise<void> | null; unanswered: boolean; held: Set<string> } = { failure: null, pending: null, unanswered: false, held: new Set() };
  const turnEvents: {
    failure: Error | null;
    failNext: (Error | null)[];
    failType: { type: string; error: Error } | null;
    tooLarge: { threadId: string; limit: number } | null;
    pending: Promise<void> | null;
    holding: boolean;
    held: (() => void)[];
    reads: { threadId: string; type: string | null; afterSeq: string | null; limit: number | null }[];
  } = {
    failure: null,
    failType: null,
    tooLarge: null,
    failNext: [],
    pending: null,
    holding: false,
    held: [],
    reads: [],
  };
  const queueReads: { failure: Error | null; failNext: (Error | null)[]; read: ((threadId: string) => Promise<void>) | null; made: number } = { failure: null, failNext: [], read: null, made: 0 };
  const threadReads: { failure: Error | null; failNext: (Error | null)[]; byThread: Map<string, Error>; read: ((threadId: string) => Promise<void>) | null; made: number } = {
    failure: null,
    failNext: [],
    byThread: new Map(),
    read: null,
    made: 0,
  };
  const retryDeliveries: { queued: boolean } = { queued: false };
  const retries: { threadId: string; turnRequestId: string | null }[] = [];
  const threadLists: { failure: Error | null; holding: boolean; held: (() => void)[] } = { failure: null, holding: false, held: [] };
  const stopRequests: { pending: Promise<void> | null; failure: Error | null; lost: Error | null; byThread: Map<string, Error | "stopping">; asked: string[] } = {
    asked: [],
    pending: null,
    failure: null,
    lost: null,
    byThread: new Map(),
  };
  const threadUpdates: { asked: (string | null)[]; made: ThreadUpdate[]; failNext: (Error | null)[]; holding: boolean; held: (() => void)[] } = { asked: [], made: [], failNext: [], holding: false, held: [] };
  const threadDeletes: { asked: string[]; failure: Error | null } = { asked: [], failure: null };
  const modelLookups: { answered: ((threadId: string) => void) | null } = { answered: null };
  const isAgentOnly = (args: SendArgs): boolean => args.input.every((part) => part.type === "text" && part.visibility === "agent-only");
  const textOfInput = (args: SendArgs): string => args.input.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const sent: SendArgs[] = [];
  const attempted: string[] = [];
  let spawned = 0;

  const turnIdOf = (threadId: string, turnSeq: number): string => `${threadId}-t${turnSeq}`;

  async function spawnDesk(id: string, deskId: string, args: SpawnArgs): Promise<{ id: string }> {
    const refused = desks.refusal(deskId, args.reasoningLevel);
    if (refused !== null) throw bbHttpError(400, "invalid_request", refused);
    const { execution } = runsOn(args, null);
    byId.set(id, {
      id,
      status: "idle",
      hasPendingInteraction: false,
      providerId: deskId,
      execution,
      environmentId: null,
      environmentBranchName: null,
      environmentHostId: null,
      archivedAt: null,
      deletedAt: null,
      parentThreadId: args.parentThreadId ?? null,
      title: args.title ?? null,
      spawnedWith: args,
      visibility: args.visibility ?? "visible",
      turns: [],
      ranOn: [],
      messages: [],
      tools: [],
      ends: [],
      failedEnds: new Map(),
      errors: [],
      background: 0,
      createdAt: clock.now,
      activityAt: clock.now,
      asks: [],
      usage: null,
      compacts: false,
      inSession: false,
      contextStarts: [],
      compactionItems: [],
      measurement: null,
    });
    const picked = { model: execution.model, reasoningLevel: execution.reasoningLevel };
    if (args.sendAt === undefined) await desks.spawned(id, deskId, picked, spawnInput(args));
    else queueScheduled(id, spawnInput(args), desks.scheduled(id, deskId, picked, spawnInput(args)));
    if (behaviour.created) await emit("thread.created", { thread: { id, originPluginId: PLUGIN_ID } });
    if (behaviour.answer === "lost") throw new Error("socket hang up");
    return { id };
  }

  const threads = {
    async spawn(args) {
      const reused = args.environment?.type === "reuse" ? args.environment.environmentId : null;
      if (reused !== null && environmentRecords.destroyed.has(reused)) throw bbHttpError(409, "environment_unavailable", "Environment unavailable");
      if (behaviour.answer === "refused") throw bbHttpError(400, "invalid_request", "Invalid environment");
      const id = `thr_${++spawned}`;
      metadata.set(id, args.pluginMetadata ?? {});
      if (args.providerId !== undefined && desks.isDesk(args.providerId)) return spawnDesk(id, args.providerId, args);
      const thread: FakeThread = {
        id,
        status: "active",
        hasPendingInteraction: false,
        ...runsOn(args, args.parentThreadId === undefined ? null : fakeThread(args.parentThreadId)),
        environmentId: reused,
        environmentBranchName: reused === null ? null : ([...byId.values()].find((thread) => thread.environmentId === reused)?.environmentBranchName ?? null),
        environmentHostId: "host_1",
        archivedAt: null,
        deletedAt: null,
        parentThreadId: args.parentThreadId ?? null,
        title: args.title ?? null,
        spawnedWith: args,
        visibility: args.visibility ?? "visible",
        turns: [],
        ranOn: [],
        messages: [],
        tools: [],
        ends: [],
        failedEnds: new Map(),
      errors: [],
        background: 0,
        createdAt: clock.now,
        activityAt: clock.now,
        asks: [],
        usage: null,
        compacts: true,
        inSession: false,
        contextStarts: [],
        compactionItems: [],
        measurement: null,
      };
      byId.set(id, thread);
      if (reused === null && provisioning.holding) provisioning.held.push(() => provision(thread));
      else if (reused === null) provision(thread);
      if (args.sendAt !== undefined) scheduleSpawnMessage(thread, args);
      else {
        recordRequest(id, { requestId: world.nextRequestId(), initiator: "user", senderThreadId: null, originPluginId: PLUGIN_ID, input: spawnInput(args) });
        if (thread.status !== "error") startTurn(thread);
      }
      if (behaviour.created) await emit("thread.created", { thread: { id, originPluginId: PLUGIN_ID } });
      if (behaviour.answer === "lost") throw new Error("socket hang up");
      return { id };
    },
    getPluginMetadata: async ({ threadId }) => {
      const value = metadata.get(threadId);
      if (value === undefined) throw new Error(`No thread ${threadId}`);
      return value;
    },
    list: async ({ threadIds, originPluginId, hasParent, archived, limit, offset = 0 }: { threadIds?: readonly string[]; originPluginId?: string; hasParent?: boolean; archived?: boolean; limit: number; offset?: number }) => {
      if (threadLists.failure !== null) throw threadLists.failure;
      const page = <T>(rows: T[]): T[] => rows.slice(offset, offset + limit);
      if (threadIds === undefined) {
        if (originPluginId !== PLUGIN_ID || hasParent !== false) throw new Error("The plugin lists threads by id, or its own top-level ones");
        const listed = [...byId.values()].filter((thread) => thread.spawnedWith.parentThreadId === undefined && thread.deletedAt === null && (archived === undefined || (thread.archivedAt !== null) === archived));
        return page(listed).map((thread) => ({ ...thread, turns: [...thread.turns] }));
      }
      const listed = page(threadIds.flatMap((id) => {
        const thread = byId.get(id);
        return thread === undefined ? [] : [{ ...thread, turns: [...thread.turns] }];
      }));
      if (threadLists.holding) await new Promise<void>((release) => threadLists.held.push(release));
      return listed;
    },
    async defaultExecutionOptions({ threadId }) {
      const { execution } = fakeThread(threadId);
      modelLookups.answered?.(threadId);
      return execution;
    },
    async send(args): Promise<Delivery> {
      attempted.push(args.threadId);
      await sends.pending;
      const thread = fakeThread(args.threadId);
      if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
      if (thread.archivedAt !== null) throw bbHttpError(409, "thread_not_writable", "Thread is archived");
      const failure = sends.failure?.threadId === args.threadId ? sends.failure : null;
      if (failure?.taken === false) throw failure.error;
      if (args.compactFirst === true) compactFirst(thread);
      sent.push(args);
      const answer = async (delivery: Delivery): Promise<Delivery> => {
        if (failure !== null) throw failure.error;
        return sends.unanswered ? new Promise(() => {}) : delivery;
      };
      if ((args.mode === "queue-if-active" && (sends.held.has(args.threadId) || (thread.status !== "idle" && thread.status !== "error"))) || (args.mode === "auto" && thread.hasPendingInteraction)) {
        const text = textOfInput(args);
        const entry: QueueRow = { id: world.nextQueuedId(), state: "queued", failureReason: null, initiator: "system", senderThreadId: args.senderThreadId ?? null, originPluginId: PLUGIN_ID, content: [{ type: "text", text, mentions: [], ...(isAgentOnly(args) ? { visibility: "agent-only" as const } : {}) }], threadId: args.threadId, text };
        queue.push(entry);
        return answer({ delivery: "queued", queuedMessage: { id: entry.id } });
      }
      const messageSequence = requestTurn(args.threadId, textOfInput(args), args.senderThreadId ?? null, "plugin", isAgentOnly(args));
      startTurn(thread);
      delivered.push({ threadId: args.threadId, text: textOfInput(args) });
      return answer({ delivery: "sent", messageSequence });
    },
    queuedMessages: {
      async list({ threadId }) {
        queueReads.made += 1;
        if (queueReads.failure !== null) throw queueReads.failure;
        const failing = queueReads.failNext.shift();
        if (failing != null) throw failing;
        if (fakeThread(threadId).deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
        const queued = queue.filter((entry) => entry.threadId === threadId && entry.state !== "claimed");
        if (queueReads.read !== null) await queueReads.read(threadId);
        return queued;
      },
      async delete({ queuedMessageId }) {
        if (queueDeletes.failure !== null) throw queueDeletes.failure;
        await removeQueued(queuedMessageId);
        if (queueDeletes.lost !== null) throw queueDeletes.lost;
        return { ok: true };
      },
    },
    events: {
      list: async ({ threadId, types, afterSeq, beforeSeq, order, limit }: { threadId: string; types?: readonly string[]; afterSeq?: string | number; beforeSeq?: string | number; order?: "asc" | "desc"; limit?: string | number }) => {
        turnEvents.reads.push({ threadId, type: types?.[0] ?? null, afterSeq: afterSeq === undefined ? null : String(afterSeq), limit: limit === undefined ? null : Number(limit) });
        await turnEvents.pending;
        if (turnEvents.failure !== null) throw turnEvents.failure;
        const failing = turnEvents.failNext.shift();
        if (failing != null) throw failing;
        if (turnEvents.failType !== null && types?.includes(turnEvents.failType.type) === true) throw turnEvents.failType.error;
        const thread = fakeThread(threadId);
        if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
        const after = afterSeq === undefined ? 0 : Number(afterSeq);
        const upTo = <T>(events: T[]): T[] => (limit === undefined ? events : events.slice(0, Number(limit)));
        const ofTurn = (turnSeq: number) => ({ kind: "turn" as const, turnId: turnIdOf(threadId, turnSeq) });
        if (types?.[0] === "client/turn/requested") {
          const requests = (turnRequests.get(threadId) ?? []).filter(({ seq }) => seq > after && (beforeSeq === undefined || seq < Number(beforeSeq)));
          const answer = upTo(order === "desc" ? requests.reverse() : requests);
          if (turnEvents.tooLarge?.threadId === threadId && answer.length > turnEvents.tooLarge.limit) throw bbHttpError(413, "event_data_too_large", "Event data too large");
          if (answer.reduce((bytes, { data }) => bytes + new TextEncoder().encode(JSON.stringify(data)).length, 0) > READ_CAP) throw bbHttpError(413, "event_data_too_large", "Event response exceeds the 8 MiB limit");
          return answer.map(({ seq, data }) => ({ seq, scope: { kind: "thread" as const }, data, createdAt: thread.activityAt }));
        }
        if (types?.[0] === "turn/input/accepted" || types?.[0] === "client/turn/rejected") {
          const settled = [
            ...(types.includes("turn/input/accepted") ? (acceptances.get(threadId) ?? []).map((seq) => ({ seq, data: null })) : []),
            ...(types.includes("client/turn/rejected") ? (rejections.get(threadId) ?? []).map(({ seq, requestId }) => ({ seq, data: { requestId, reason: "turn_start_unconfirmed", message: "The agent did not start a turn for this message" } })) : []),
          ].filter(({ seq }) => seq > after).sort((a, b) => a.seq - b.seq);
          return upTo(order === "desc" ? settled.reverse() : settled).map(({ seq, data }) => ({ seq, scope: { kind: "thread" as const }, data, createdAt: thread.activityAt }));
        }
        if (types?.[0] === "item/completed") {
          const all = [
            ...thread.messages.map(({ seq, text, nested }) => ({ seq, data: { item: { type: "agentMessage", text }, ...(nested ? { parentToolCallId: `call-${seq}` } : {}) } })),
            ...thread.tools.map((seq) => ({ seq, data: { item: { type: "commandExecution", command: "npm test" } } })),
            ...thread.compactionItems.map((seq) => ({ seq, data: { item: { type: "contextCompaction", id: `compaction-${seq}` } } })),
          ].sort((a, b) => a.seq - b.seq);
          const items = all.filter(({ seq }) => seq > after && (beforeSeq === undefined || seq < Number(beforeSeq)));
          return upTo(order === "desc" ? items.reverse() : items).map(({ seq, data }) => ({ seq, scope: ofTurn(Math.max(...thread.turns.filter((turn) => turn < seq))), data, createdAt: thread.activityAt }));
        }
        if (types?.[0] === "turn/started" && types.length > 1) {
          const lifecycle = [...thread.turns, ...thread.ends].filter((seq) => seq > after).sort((a, b) => a - b);
          return upTo(order === "desc" ? lifecycle.reverse() : lifecycle).map((seq) => ({ seq, scope: ofTurn(Math.max(...thread.turns.filter((turn) => turn <= seq))), data: null, createdAt: thread.activityAt }));
        }
        if (types?.[0] === "turn/completed") {
          const how = (seq: number) => {
            const failed = thread.failedEnds.get(seq);
            return failed === undefined ? { status: "completed" } : { status: "failed", ...(failed === null ? {} : { error: { message: failed } }) };
          };
          return upTo(thread.ends.filter((seq) => seq > after).map((seq) => ({ seq, scope: ofTurn(Math.max(...thread.turns.filter((turn) => turn < seq))), data: how(seq), createdAt: thread.activityAt })));
        }
        if (types?.includes("provider/error") === true) {
          const errors = thread.errors.filter(({ seq }) => seq > after);
          return upTo(order === "desc" ? errors.reverse() : errors).map(({ seq, detail }) => ({ seq, scope: { kind: "thread" as const }, data: { message: "Provider error", detail, providerThreadId: `provider-${threadId}` }, createdAt: thread.activityAt }));
        }
        if (types?.[0] === "thread/identity") {
          const starts = thread.contextStarts.filter((seq) => seq > after);
          return upTo(order === "desc" ? starts.reverse() : starts).map((seq) => ({ seq, scope: { kind: "thread" as const }, data: null, createdAt: thread.activityAt }));
        }
        if (types?.[0] === "thread/contextWindowUsage/updated") {
          const { measurement } = thread;
          return measurement === null || measurement.seq <= after ? [] : [{ seq: measurement.seq, scope: ofTurn(measurement.turnSeq), data: { contextWindowUsage: { usedTokens: measurement.usedTokens } }, createdAt: thread.activityAt }];
        }
        if (types?.[0] === "turn/started" && order === "asc") {
          return upTo(thread.turns.filter((seq) => seq > after).map((seq) => ({ seq, scope: ofTurn(seq), data: null, createdAt: thread.activityAt })));
        }
        if (types === undefined) return [{ seq: world.latestSeq(), scope: { kind: "thread" as const }, data: null, createdAt: thread.activityAt }];
        const latest = thread.turns.at(-1);
        if (turnEvents.holding) await new Promise<void>((release) => turnEvents.held.push(release));
        return latest === undefined ? [] : [{ seq: latest, scope: ofTurn(latest), data: null, createdAt: thread.activityAt }];
      },
    },
    interactions: {
      list: async ({ threadId }: { threadId: string }) => fakeThread(threadId).asks.map((ask) => ({ ...ask })),
      async resolve({ threadId, interactionId, resolution }: { threadId: string; interactionId: string; resolution: { decision: string } | { kind: string; answers?: Record<string, { selected: string[]; freeText?: string }> } }) {
        const valid = pendingInteractionResolutionSchema.safeParse(resolution);
        if (!valid.success) throw bbHttpError(400, "invalid_request", valid.error.issues.map(({ message }) => message).join("; "));
        if ("decision" in resolution) {
          if (resolution.decision !== "deny") throw new Error("The plugin only ever declines an ask");
          return settleAsk(threadId, interactionId, { how: "deny" });
        }
        if (resolution.kind !== "user_answer" || resolution.answers === undefined) throw new Error("The plugin only ever declines an ask");
        const ask = fakeThread(threadId).asks.find(({ id }) => id === interactionId);
        const questions = ask?.payload.kind === "user_question" ? ask.payload.questions.map(({ id }) => id) : [];
        const answers = Object.entries(resolution.answers);
        if (answers.length !== questions.length || answers.some(([id, { selected, freeText }]) => !questions.includes(id) || selected.length > 0 || freeText === undefined)) throw new Error("The plugin answers each question with free text only");
        const settled = settleAsk(threadId, interactionId, { how: "answer", freeText: answers.map(([, { freeText }]) => freeText ?? "").join("\n") });
        desks.resolved(interactionId, { kind: "user_answer", answers: Object.fromEntries(answers.map(([id, { selected, freeText }]) => [id, { selected, ...(freeText === undefined ? {} : { freeText }) }])) });
        return settled;
      },
      async respond({ threadId, interactionId, value }: { threadId: string; interactionId: string; value: unknown }) {
        const ask = fakeThread(threadId).asks.find(({ id }) => id === interactionId);
        if (ask?.payload.kind !== "plugin") {
          if (JSON.stringify(value) !== JSON.stringify({ action: "decline" })) throw new Error("The plugin only ever declines a provider's request");
          return settleAsk(threadId, interactionId, { how: "decline" });
        }
        const questions = z.object({ questions: z.array(z.unknown()) }).parse(ask.payload.data).questions.map((_, i) => `question-${i + 1}`);
        const { answers } = z.object({ answers: z.record(z.string(), z.object({ selected: z.array(z.string()).length(0), freeText: z.string().min(1) })) }).parse(value);
        if (Object.keys(answers).join() !== questions.join()) throw bbHttpError(400, "invalid_request", "The form's answers don't match its questions");
        return settleAsk(threadId, interactionId, { how: "submit", freeText: Object.values(answers).map(({ freeText }) => freeText).join("\n") });
      },
      cancel: async ({ threadId, interactionId }: { threadId: string; interactionId: string }) => settleAsk(threadId, interactionId, { how: "cancel" }),
    },
    async retry({ threadId, turnRequestId }: { threadId: string; turnRequestId?: string }) {
      const thread = fakeThread(threadId);
      retries.push({ threadId, turnRequestId: turnRequestId ?? null });
      if (thread.status !== "error") throw bbHttpError(409, "no_failed_turn", `Thread ${threadId} has no failed turn to retry: it is ${thread.status}.`);
      const failed = turnRequests.get(threadId)?.at(-1)?.data.requestId;
      if (turnRequestId !== undefined && failed !== turnRequestId) throw bbHttpError(409, "no_failed_turn", `Turn ${turnRequestId} is not the failed turn on thread ${threadId}; its most recent turn is ${failed}.`);
      const original = originalOfFailed(threadId);
      if (retryDeliveries.queued) {
        const text = "Please continue.";
        const entry: QueueRow = { id: world.nextQueuedId(), state: "queued", failureReason: null, initiator: "system", senderThreadId: null, originPluginId: null, content: [{ type: "text", text, mentions: [], visibility: "agent-only" }], threadId, text, retryOf: original };
        queue.push(entry);
        return { ok: true as const, delivery: "queued" as const, attempt: 2, queuedMessageId: entry.id, sendAt: null, turnRequestId: original, waitingOn: { kind: "thread-busy" as const } };
      }
      retryTurn(threadId, original);
      startTurn(thread);
      return { ok: true as const, delivery: "sent" as const, attempt: 2, turnRequestId: original };
    },
    async stop({ threadId }) {
      stopRequests.asked.push(threadId);
      await stopRequests.pending;
      const own = stopRequests.byThread.get(threadId);
      if (own instanceof Error) throw own;
      if (stopRequests.failure !== null) throw stopRequests.failure;
      const thread = fakeThread(threadId);
      const leaves = own ?? stops;
      const interrupted = thread.status !== "idle" && leaves === "idle";
      thread.status = leaves;
      thread.background = 0;
      if (interrupted) endTurn(thread, "Interrupted halfway.");
      if (interrupted) await emit("thread.idle", { thread: { ...ref(threadId), environmentId: thread.environmentId }, lastAssistantText: "Interrupted halfway." });
      if (stopRequests.lost !== null) throw stopRequests.lost;
    },
    archive: ({ threadId }: { threadId: string }) => archiveTree(threadId),
    async unarchive({ threadId }: { threadId: string }) {
      const thread = fakeThread(threadId);
      if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
      const owner = thread.spawnedWith.lifecycleOwnerThreadId;
      if (owner !== undefined && fakeThread(owner).archivedAt !== null) throw bbHttpError(409, "lifecycle_owner_archived", "Lifecycle owner must be unarchived first");
      if (thread.archivedAt === null) return;
      thread.archivedAt = null;
      await emit("thread.unarchived", { thread: ref(threadId) });
    },
    async delete({ threadId, childThreadsConfirmed }: { threadId: string; childThreadsConfirmed: boolean }) {
      threadDeletes.asked.push(threadId);
      if (threadDeletes.failure !== null) throw threadDeletes.failure;
      await deleteTree(threadId, childThreadsConfirmed);
    },
    output: async ({ threadId }: { threadId: string }) => ({ output: outputOf(threadId) }),
    async get({ threadId }: { threadId: string }) {
      threadReads.made += 1;
      if (threadReads.read !== null) await threadReads.read(threadId);
      if (threadReads.failure !== null) throw threadReads.failure;
      const failing = threadReads.failNext.shift() ?? threadReads.byThread.get(threadId);
      if (failing != null) throw failing;
      const { title, status, visibility, deletedAt } = fakeThread(threadId);
      if (deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
      return { title, status, visibility };
    },
    async update({ threadId, title, visibility, parentThreadId, model, reasoningLevel }: ThreadUpdate) {
      threadUpdates.asked.push(title ?? null);
      if (threadUpdates.holding) await new Promise<void>((release) => threadUpdates.held.push(release));
      const failing = threadUpdates.failNext.shift();
      if (failing != null) throw failing;
      const thread = fakeThread(threadId);
      if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
      if (typeof parentThreadId === "string" && (fakeThread(parentThreadId).archivedAt !== null || fakeThread(parentThreadId).deletedAt !== null)) throw bbHttpError(400, "parent_thread_invalid", "Parent thread is archived or deleted");
      if (model === null || reasoningLevel === null) throw new Error("The fake bb clears no model of a thread: the plugin never asks it to");
      if (model !== undefined || reasoningLevel !== undefined) catalog.runOn(thread, model, reasoningLevel);
      threadUpdates.made.push({ threadId, ...(title === undefined ? {} : { title }), ...(visibility === undefined ? {} : { visibility }), ...(parentThreadId === undefined ? {} : { parentThreadId }), ...(model === undefined ? {} : { model }), ...(reasoningLevel === undefined ? {} : { reasoningLevel }) });
      if (title !== undefined) thread.title = title;
      if (visibility !== undefined) thread.visibility = visibility;
      if (parentThreadId !== undefined) thread.parentThreadId = parentThreadId;
    },
    async context({ threadId }: { threadId: string }) {
      const thread = fakeThread(threadId);
      if (thread.deletedAt !== null) throw bbHttpError(404, "thread_not_found", "Thread not found");
      return { usage: thread.usage === null ? null : { ...thread.usage } };
    },
    storageLocation: async ({ threadId }: { threadId: string }) => ({ hostId: LOCAL_HOST, storageRootPath: `/storage/${threadId}` }),
  } satisfies Parameters<typeof attachmentCopier>[0]["sdk"]["threads"] & SpawnBb["sdk"]["threads"] & ManagerBb["sdk"]["threads"] & SettingsBb["sdk"]["threads"] & AgentsBb["sdk"]["threads"] & IssuesBb["sdk"]["threads"] & InboxBb["sdk"]["threads"] & TurnsBb["sdk"]["threads"] & VerifyBb["sdk"]["threads"] & PrWatchBb["sdk"]["threads"] & Pick<RelayBb["sdk"]["threads"], "retry"> & Parameters<typeof createChats>[0]["bb"]["sdk"]["threads"];

  return {
    threads,
    behaviour,
    sends,
    turnEvents,
    queueReads,
    threadReads,
    retryDeliveries,
    retries,
    threadLists,
    stopRequests,
    threadUpdates,
    threadDeletes,
    modelLookups,
    sent,
    attempted,
    textOfInput,
    spawned: (): number => spawned,
  };
}
