import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BbPluginApi, PluginAgentConfiguration, PluginAgentConfigurationContext, PluginAgentToolResult, PluginStorage } from "@get-bb/plugin-sdk";
import { createFakePluginHost, type FakePluginHarness } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";
import { messageOf } from "../../error-text.ts";
import { issueTag, needsYouTag, noteTag, settingsTag, roundBodyKey, type ComposerRequest } from "../../contract.ts";
import { roundKeySchema } from "../../model/feed/round.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";
import type { CheckId } from "../../model/verdict/check.ts";
import { registerAgentTools } from "../agents/agent-tools.ts";
import { createAgents } from "../agents/agents.ts";
import { defaultBranchReader, placementFactsReader } from "../agents/environments.ts";
import { forwardThreadEvents } from "../agents/events/thread-events.ts";
import { answerer } from "../board/answer.ts";
import { boardHandlers, openIssuesHandler } from "../board/board-rpc.ts";
import { settingsHandlers } from "../manager/settings-rpc.ts";
import { createFeedReader } from "../feed/feed-reader.ts";
import { feedHandlers } from "../feed/feed-rpc.ts";
import { issueTagPublisher } from "../feed/issue-tags.ts";
import { createBoard } from "../board/board.ts";
import { needsYouCounts } from "../board/needs-you.ts";
import { createInbox } from "../inbox/inbox.ts";
import { watchOwnTree } from "../inbox/own-tree-watch.ts";
import { compactionReading, watchCompactedContext } from "../manager/compaction-watch.ts";
import { watchAgentThreads } from "../inbox/thread-watch.ts";
import { watchTurnEnds } from "../agents/events/turn-end.ts";
import { registerIssueTools } from "../issues/issue-tools.ts";
import { issueTurns, type IssueTurns } from "../issues/issue-turns.ts";
import { createIssues } from "../issues/issues.ts";
import { currentViews } from "../issues/views/current-views.ts";
import { pluginInstance } from "../lifetime.ts";
import { watchViews } from "../issues/views/view-watch.ts";
import { openMemoryRoot } from "../memory/memory-files.ts";
import { memoryHandlers } from "../memory/memory-rpc.ts";
import { managerHandlers } from "../manager/manager-rpc.ts";
import { createReview } from "../review/review.ts";
import { registerReviewTool } from "../review/review-tool.ts";
import { registerRoles } from "../roles.ts";
import { createSpawner } from "../spawn.ts";
import { openStore } from "../store/store.ts";
import { toldWrites } from "../store/told-writes.ts";
import { registerCommentTool } from "../feed/comment-tool.ts";
import { registerCrewTools } from "../tools/crew-tools.ts";
import { registerHandoffTool } from "../tools/handoff-tool.ts";
import { attachmentCopier, imageCopier } from "../attachments/copy-in.ts";
import { attachmentHandlers } from "../attachments/open-attachment.ts";
import { notesHandlers } from "../chat/reply/notes-rpc.ts";
import type { ToolsBb } from "../tools/tool-kit.ts";
import { createChats } from "../chat/lifecycle/chats.ts";
import { registerDesks } from "../chat/desk.ts";
import { createChatQuestions, questionHandlers } from "../chat/questions/chat-questions.ts";
import { createRelay } from "../chat/relay/relay.ts";
import { registerReplyTool } from "../chat/reply/reply-tool.ts";
import { answerWorkThreadQuestions } from "../chat/work-asks.ts";
import { createFinalChecks } from "../verify/final-check/final-checks.ts";
import { registerVerdictTool } from "../verify/verdict-tool.ts";
import { createVerify } from "../verify/verify.ts";
import { createPrWatch } from "../watch/pr-watch.ts";
import { fakeCatalog } from "./fake-bb/catalog.ts";
import { fakeEnvironments, PROJECT_NAME } from "./fake-bb/environments.ts";
import { threadDriving } from "./fake-bb/drive.ts";
import { fakeThreadsApi, type SpawnBehaviour, type StopBehaviour } from "./fake-bb/thread-api.ts";
import { fakeThreads, PLUGIN_ID, type Metadata, type ThreadRef } from "./fake-threads.ts";
import { fakeForges } from "./fake-forges.ts";
import { newThreadRequest, profileNamed, settled } from "./helpers.ts";
import { memoryStorage } from "./memory-storage.ts";
import { verifyOff } from "./test-store.ts";

export type Storage = Pick<PluginStorage, "database" | "migrate">;

export function harness(spawns: SpawnBehaviour = { created: true, answer: "thread" }, stops: StopBehaviour = "idle", storage: Storage = memoryStorage().storage, turnWaitMs: number | null = null) {
  const clock = { now: 1_000_000 };
  const catalog = fakeCatalog();
  const environments = fakeEnvironments();
  const forges = fakeForges();
  const world = fakeThreads({ clock, environments });
  const api = fakeThreadsApi({ world, catalog, environments, clock, spawns, stops });
  const turnsTaken: { holding: boolean; held: { issueId: IssueId; release(): void }[] } = { holding: false, held: [] };
  let openedStore = openStore(storage);
  const memoryWrites: CoordinatorId[] = [];
  const memory = openMemoryRoot(join(mkdtempSync(join(tmpdir(), "coordinator-test-")), "data.db"), openedStore, (id) => memoryWrites.push(id));
  const tools = new Map<string, { description: string; parameters: z.ZodType; instructions: string | null; run(input: unknown, threadId: string, signal: AbortSignal): Promise<PluginAgentToolResult> }>();
  let configure: ((context: PluginAgentConfigurationContext) => PluginAgentConfiguration) | null = null;
  const invalidated: string[] = [];
  const warnings: string[] = [];
  const disposers: (() => void)[] = [];
  const reviewers = { reportAtOnce: true };
  let bindings = 0;
  const agents: ToolsBb["agents"] & Parameters<typeof registerRoles>[0]["agents"] = {
    registerTool(tool) {
      tools.set(tool.name, { description: tool.description, parameters: tool.parameters, instructions: tool.instructions ?? null, run: async (input, threadId, signal) => tool.execute(tool.parameters.parse(input), { threadId, projectId: "prj_1", signal }) });
    },
    configure(provider) {
      configure = provider;
    },
  };
  const fakeBb = {
    pluginId: PLUGIN_ID,
    sdk: { threads: api.threads, providers: catalog.providersArea, ...environments.sdk },
    log: { warn: (message: string) => void warnings.push(message) },
    onDispose: (hook: () => void) => void disposers.push(hook),
    events: { on: world.on },
    agents,
    providers: { register: world.desks.register },
  };

  const refreshBoard = (id: CoordinatorId) => invalidated.push(`board:${id}`);

  const refreshCoordinators = () => invalidated.push("coordinators");

  function wire() {
    const instance = pluginInstance(fakeBb);
    const { bb } = instance;
    const written = toldWrites(openedStore);
    const store = instance.bind(written.store);
    const refreshIssues = (id: CoordinatorId) => {
      refreshBoard(id);
      issueTags.publish(id);
    };
    const onChange = (id: CoordinatorId) => {
      refreshIssues(id);
      views.changed(id);
      viewWatch.changed(id);
      chatQuestions.changed(id);
    };
    const onRemoved = (id: CoordinatorId) => {
      threadEvents.forget(id);
      issueTags.forget(id);
      needsYou.forget(id);
      refreshCoordinators();
    };
    const spawner = createSpawner(bb, store, memory, (role) => {
      bindings++;
      if (role.kind === "chat") inbox.recorded(role.coordinatorId);
      else if (role.kind !== "coordinator") onChange(role.coordinatorId);
      if (role.kind === "reviewer" && reviewers.reportAtOnce) void reportsNothing(role.checkId);
    });
    const board = createBoard(bb, store);
    const needsYou = needsYouCounts({ current: (id) => viewWatch.current(id), publish: (id) => invalidated.push(needsYouTag(id)) });
    const issueTags = issueTagPublisher({ store, invalidate: (tags) => invalidated.push(...tags) });
    const compacted = compactionReading({ bb, store });
    const inbox = createInbox({ bb, store, memory, reading: compacted, onChange });
    const views = currentViews({ bb, store });
    const viewWatch = watchViews({ bb, store, views, inbox, publish: (id) => issueTags.publish(id), observed: needsYou.observed, now: () => clock.now });
    const relay = createRelay({ bb, store, views, bind: spawner.bindByMetadata, spawnWork: spawner.work, now: () => clock.now, refreshNote: (id) => invalidated.push(noteTag(id)), signal: instance.signal });
    written.tell((id) => {
      viewWatch.changed(id);
      relay.wrote(id);
    });
    const answer = answerer({ store, inbox, views });
    const chatQuestions = createChatQuestions({ bb, store, relay, answer });
    const turns = heldWhileTaken(turnWaitMs === null ? issueTurns(instance.signal) : issueTurns(instance.signal, turnWaitMs));
    const prWatch = createPrWatch({ bb, store, inbox, run: forges.run, now: () => clock.now });
    const chats = createChats({ bb, store, spawner, relay, onChange: refreshCoordinators, onRemoved, onSwitchedOff: (id) => inbox.recorded(id), now: () => clock.now });
    const agents = createAgents({ bb, store, spawner, inbox, memory, turns, prs: prWatch, placementFacts: placementFactsReader(bb, store), onChange, deleteChats: chats.deleteChats, onRemoved });
    const issues = createIssues({ bb, store, views, onChange });
    const review = createReview({ bb, store, spawner, memory, turns, now: () => clock.now });
    const verify = createVerify({ bb, store, spawner, review, memory, inbox, turns, now: () => clock.now });
    const finalChecks = createFinalChecks({ bb, store, views, turns, verify, defaultBranch: defaultBranchReader(bb, store), now: () => clock.now });
    registerRoles(bb, store);
    registerDesks(bb, relay, chatQuestions);
    registerReplyTool(bb, { store, relay, copyImages: imageCopier(bb) });
    answerWorkThreadQuestions(bb, store);
    registerCrewTools(bb, { store, inbox, memory, board, answer, onChange: refreshIssues, copyImages: imageCopier(bb), spoke: relay.endedQuietly, chatQuestions });
    registerIssueTools(bb, { store, issues });
    registerAgentTools(bb, { store, agents });
    registerHandoffTool(bb, { store, verify, prs: prWatch, copyIn: attachmentCopier(bb) });
    registerCommentTool(bb, { store, inbox, turns });
    registerReviewTool(bb, { store, review });
    registerVerdictTool(bb, { store, verify, copyIn: attachmentCopier(bb) });
    const threadEvents = forwardThreadEvents(bb, { store, agents, verify, onChange, refreshBoard: refreshIssues, refreshIssue: (id, issueId) => invalidated.push(issueTag(id, issueId)) });
    watchAgentThreads({ bb, store, inbox });
    const turnEnds = watchTurnEnds({ bb, store, inbox, verify, turns });
    watchOwnTree({ bb, store, inbox });
    watchCompactedContext({ bb, store, reading: compacted });
    return { spawner, inbox, verify, agents, chats, turnEnds, prWatch, finalChecks, viewWatch, issueTags, relay, rpc: { ...memoryHandlers(store, memory, inbox), ...boardHandlers({ store, board, needsYou, inbox, answer }), ...settingsHandlers({ bb, store, onChange: (id) => invalidated.push(settingsTag(id)) }), ...openIssuesHandler({ store, board }), ...feedHandlers({ store, reader: createFeedReader(bb, store), inbox }), ...managerHandlers({ bb, store, chats, onChange: refreshCoordinators }), ...chats.handlers, ...questionHandlers(chatQuestions), ...attachmentHandlers(bb, store), ...notesHandlers(bb, store) } };
  }
  function heldWhileTaken(turns: IssueTurns): IssueTurns {
    const held =
      <T>(issueId: IssueId, operation: () => Promise<T>) =>
      async (): Promise<T> => {
        if (turnsTaken.holding) await new Promise<void>((release) => turnsTaken.held.push({ issueId, release }));
        return operation();
      };
    return {
      run: (coordinatorId, issueId, operation) => turns.run(coordinatorId, issueId, held(issueId, operation)),
      runIfFree: (coordinatorId, issueId, operation) => turns.runIfFree(coordinatorId, issueId, held(issueId, operation)),
    };
  }

  let plugin = wire();

  async function reportsNothing(checkId: CheckId): Promise<void> {
    const review = openedStore.check(checkId)?.review;
    if (review?.state !== "running") throw new Error(`The review of ${checkId} isn't running as its reviewer binds.`);
    const tool = tools.get("issue_review");
    if (tool === undefined) throw new Error("No tool issue_review");
    await tool.run({ findings: [] }, review.reviewerThreadId, new AbortController().signal);
    await world.idle(review.reviewerThreadId, "Reviewed.");
  }

  return {
    get store() {
      return openedStore;
    },
    memory,
    get spawner() {
      return plugin.spawner;
    },
    spawns: api.behaviour,
    sends: api.sends,
    modelLookups: api.modelLookups,
    providers: catalog.providers,
    get inbox() {
      return plugin.inbox;
    },
    get rpc() {
      return plugin.rpc;
    },
    async chatOn(id: CoordinatorId): Promise<string> {
      const { threadId } = await plugin.rpc.setChat({ coordinatorId: id, on: true });
      const { workThreadId } = openedStore.coordinator(id) ?? assert.fail(`${id} isn't started`);
      await this.call("crew_catch_up", {}, workThreadId);
      await world.idle(workThreadId, null);
      return threadId;
    },
    desks: world.desks,
    async startedOnDesk(deskId: string, text: string): Promise<string> {
      return (await api.threads.spawn({ projectId: "prj_1", providerId: deskId, environment: { type: "project-default" }, input: [{ type: "text", text, mentions: [] }] })).id;
    },
    async createManager(name: string): Promise<CoordinatorId> {
      return coordinatorIdSchema.parse((await plugin.rpc.createCoordinator({ profile: profileNamed(name) })).coordinatorId);
    },
    async startManager(name: string, { goal = name, verify = true, request = newThreadRequest(goal), inChat = false }: { goal?: string; verify?: boolean; request?: ComposerRequest; inChat?: boolean } = {}): Promise<{ coordinatorId: CoordinatorId; threadId: string }> {
      const coordinatorId = await this.createManager(name);
      if (!verify) verifyOff(storage, coordinatorId);
      if (inChat) return { coordinatorId, threadId: (await plugin.rpc.startCoordinator({ coordinatorId, request })).threadId };
      const notStarted = openedStore.startOf(coordinatorId);
      if (notStarted?.kind !== "not-started") assert.fail(`${coordinatorId} is started already`);
      return { coordinatorId, threadId: await plugin.spawner.coordinator(coordinatorId, notStarted, request) };
    },
    project: environments.project,
    github: forges.github,
    gitlab: forges.gitlab,
    git: environments.git,
    hostFiles: environments.hostFiles,
    environments: environments.records,
    repo: environments.repo,
    provisioning: environments.provisioning,
    commit(threadId: string, sha: string): void {
      environments.commit(world.environmentOf(threadId), sha);
    },
    push(threadId: string): string {
      const branch = environments.push(world.environmentOf(threadId));
      if (branch === null) throw new Error(`${threadId} has no branch checked out to push`);
      return branch;
    },
    turnEvents: api.turnEvents,
    queueDeletes: world.queueDeletes,
    queueReads: api.queueReads,
    threadReads: api.threadReads,
    retried: () => [...api.retries],
    retryDeliveries: api.retryDeliveries,
    threadLists: api.threadLists,
    turnsTaken,
    stopRequests: api.stopRequests,
    threadUpdates: api.threadUpdates,
    threadDeletes: api.threadDeletes,
    sidebar: {
      archive: (threadId: string): Promise<void> => world.archiveTree(threadId),
      unarchive: (threadId: string): Promise<void> => api.threads.unarchive({ threadId }),
      delete: (threadId: string): Promise<void> => world.deleteTree(threadId, true),
      rename: (threadId: string, title: string): void => void (world.fakeThread(threadId).title = title),
    },
    clock,
    askAnswers: world.askAnswers,
    async tick(): Promise<void> {
      const warned = (pass: string) => (error: unknown) => fakeBb.log.warn(`Could not ${pass}; the next tick tries again: ${messageOf(error)}`);
      await plugin.chats.reconcile();
      await plugin.agents.reconcile().catch(warned("reconcile the agents"));
      await plugin.turnEnds.reconcile().catch(warned("judge the agents' turns"));
      await plugin.prWatch.tick(clock.now).catch(warned("read the issues' pull requests"));
      await plugin.finalChecks.tick().catch(warned("read which final checks are due"));
      await plugin.verify.reconcile().catch(warned("reconcile the verifiers"));
      await plugin.viewWatch.tick();
      await plugin.relay.tick().catch(warned("check the chats' open turns"));
      for (const { id } of openedStore.coordinators()) plugin.issueTags.publish(id);
      await plugin.inbox.tick(clock.now);
      await settled();
    },
    reload(): void {
      disposers.splice(0).forEach((hook) => hook());
      world.clearHandlers();
      tools.clear();
      openedStore = openStore(storage);
      plugin = wire();
    },
    load(entry: (bb: BbPluginApi) => void): FakePluginHarness {
      const host = createFakePluginHost({ pluginId: PLUGIN_ID, sdk: fakeBb.sdk, agentSkillIds: manifestSkillIds() });
      entry(host.bb);
      return host.harness;
    },
    thread: world.fakeThread,
    compactContext: world.compactContext,
    endSession: world.endSession,
    environment: world.environmentOf,
    spawned: api.spawned,
    sent: () => [...api.sent],
    doorbellsSent: (threadId: string) => api.sent.filter((args) => args.threadId === threadId).map(api.textOfInput),
    sendAttempts: () => [...api.attempted],
    async opened(coordinatorId: CoordinatorId, issueId: IssueId) {
      const feed = await plugin.rpc.issueFeed({ coordinatorId, issueId });
      const rounds = feed.entries.flatMap((entry) => (entry.kind === "round" ? [entry.round] : []));
      const keys = rounds.map(({ key }) => roundBodyKey(coordinatorId, issueId, roundKeySchema.parse(key)));
      const bodies = await plugin.rpc.roundBodies({ keys });
      return { feed, rounds: rounds.map((round, i) => ({ round, body: bodies[keys[i] ?? ""] ?? assert.fail(`no body of round ${round.number}`) })) };
    },
    invalidated: () => [...invalidated],
    warnings: () => [...warnings],
    ...threadDriving(world),
    reviewers,
    dispose: () => disposers.forEach((hook) => hook()),
    memoryWrites: () => [...memoryWrites],
    bindings: () => bindings,
    metadataOf(threadId: string): Metadata {
      const value = world.metadata.get(threadId);
      if (value === undefined) throw new Error(`No thread ${threadId}`);
      return value;
    },
    async threadCreated(thread: ThreadRef, pluginMetadata: Metadata): Promise<void> {
      world.metadata.set(thread.id, pluginMetadata);
      await world.emit("thread.created", { thread });
    },
    configurationFor(threadId: string, pluginMetadata: PluginAgentConfigurationContext["pluginMetadata"]): PluginAgentConfiguration {
      if (configure === null) throw new Error("No configure callback");
      return configure(configurationContext(threadId, pluginMetadata));
    },
    tools: () => [...tools].map(([name, { description, parameters, instructions }]) => ({ name, description, parameters, instructions })),
    async call(tool: string, input: unknown, threadId: string, signal: AbortSignal = new AbortController().signal): Promise<PluginAgentToolResult> {
      const registered = tools.get(tool);
      if (registered === undefined) throw new Error(`No tool ${tool}`);
      return registered.run(input, threadId, signal);
    },
  };
}

function manifestSkillIds(): string[] {
  const root = join(import.meta.dirname, "../../..");
  const manifest = z.object({ bb: z.object({ skills: z.array(z.string()) }) }).parse(JSON.parse(readFileSync(join(root, "package.json"), "utf8")));
  return manifest.bb.skills.flatMap((dir) => readdirSync(join(root, dir)));
}

function configurationContext(threadId: string, pluginMetadata: PluginAgentConfigurationContext["pluginMetadata"]): PluginAgentConfigurationContext {
  return {
    pluginMetadata,
    thread: { id: threadId, title: null, parentThreadId: null, sourceThreadId: null },
    project: { id: "prj_1", kind: "standard", name: PROJECT_NAME, gitRemoteUrl: null },
    environment: { id: "env_1", name: null, path: "/work/webhooks", branchName: "main", workspaceProvisionType: null },
    host: { id: "host_1", name: "This Mac" },
    provider: { id: "claude-code", model: "opus", capabilities: { supportsNativeUserQuestion: true } },
    origin: { kind: null, pluginId: null },
  };
}

