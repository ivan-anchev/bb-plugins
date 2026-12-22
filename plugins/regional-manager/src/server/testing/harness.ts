// Tests only: the server's modules wired as server.ts wires them, over an in-memory database, a
// temporary memory folder and a fake bb (fake-bb/) that records what the plugin registers, with gh
// and glab answering as fake forges (fake-forges.ts).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BbPluginApi, PluginAgentConfiguration, PluginAgentConfigurationContext, PluginAgentToolResult, PluginStorage } from "@get-bb/plugin-sdk";
import { createFakePluginHost, type FakePluginHarness } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";
import { messageOf } from "../../error-text.ts";
import { issueTag, noteTag, settingsTag, roundBodyKey, type ComposerRequest } from "../../contract.ts";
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
import { fakeThreads, PLUGIN_ID, type Metadata, type ThreadRef } from "./fake-bb/threads.ts";
import { fakeForges } from "./fake-forges.ts";
import { newThreadRequest, profileNamed, settled } from "./helpers.ts";
import { memoryStorage } from "./memory-storage.ts";
import { verifyOff } from "./test-store.ts";

export type Storage = Pick<PluginStorage, "database" | "migrate">;

/**
 * `storage`: the plugin's database, as bb keeps it across reloads; a test may give one an earlier
 * version of the plugin used. `turnWaitMs`: how long a tool call waits for its issue's turn (null:
 * the plugin's own bound); a test shortens it to see a call refused.
 */
export function harness(spawns: SpawnBehaviour = { created: true, answer: "thread" }, stops: StopBehaviour = "idle", storage: Storage = memoryStorage().storage, turnWaitMs: number | null = null) {
  /** The time the tick runs at; a test moves it on. */
  const clock = { now: 1_000_000 };
  const catalog = fakeCatalog();
  const environments = fakeEnvironments();
  const forges = fakeForges();
  const world = fakeThreads({ clock, environments });
  const api = fakeThreadsApi({ world, catalog, environments, clock, spawns, stops });
  /**
   * Set `holding` to keep each operation that takes an issue's turn (issue-turns.ts), once it holds
   * the turn and before it runs, until the test calls its release in `held`, which names its issue.
   */
  const turnsTaken: { holding: boolean; held: { issueId: IssueId; release(): void }[] } = { holding: false, held: [] };
  let openedStore = openStore(storage);
  const memoryWrites: CoordinatorId[] = [];
  const memory = openMemoryRoot(join(mkdtempSync(join(tmpdir(), "coordinator-test-")), "data.db"), openedStore, (id) => memoryWrites.push(id));
  const tools = new Map<string, { description: string; parameters: z.ZodType; instructions: string | null; run(input: unknown, threadId: string, signal: AbortSignal): Promise<PluginAgentToolResult> }>();
  let configure: ((context: PluginAgentConfigurationContext) => PluginAgentConfiguration) | null = null;
  const invalidated: string[] = [];
  const warnings: string[] = [];
  const disposers: (() => void)[] = [];
  /**
   * How a reviewer the plugin starts behaves, as a provider would run it: by default it reports no
   * findings at once and its turn ends, so a done handoff's verifier starts as it would after a
   * review; `reportAtOnce` false leaves each reviewer running for the test to drive.
   */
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

  /** The plugin's modules over the store and the fake bb, wired as server.ts wires them. */
  function wire() {
    const instance = pluginInstance(fakeBb);
    const { bb } = instance;
    // why shadowed: the modules act through the store bound to their instance; the tests read the store as it is.
    const written = toldWrites(openedStore);
    const store = instance.bind(written.store);
    // why the issues' tags with the board's, as server.ts does: whatever refreshes a board may have written to its issues.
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
      refreshCoordinators();
    };
    const spawner = createSpawner(bb, store, memory, (role) => {
      bindings++;
      if (role.kind === "chat") inbox.recorded(role.coordinatorId);
      else if (role.kind !== "coordinator") onChange(role.coordinatorId);
      if (role.kind === "reviewer" && reviewers.reportAtOnce) void reportsNothing(role.checkId);
    });
    const board = createBoard(bb, store);
    const issueTags = issueTagPublisher({ store, invalidate: (tags) => invalidated.push(...tags) });
    const compacted = compactionReading({ bb, store });
    const inbox = createInbox({ bb, store, memory, reading: compacted, onChange });
    const views = currentViews({ bb, store });
    const viewWatch = watchViews({ bb, store, views, inbox, publish: (id) => issueTags.publish(id), now: () => clock.now });
    const relay = createRelay({ bb, store, views, bind: spawner.bindByMetadata, spawnWork: spawner.work, now: () => clock.now, refreshNote: (id) => invalidated.push(noteTag(id)), signal: instance.signal });
    // why the relay too: a question asked on an issue owes the manager's chat a line pointing to it, whoever asked it.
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
    return { spawner, inbox, verify, agents, chats, turnEnds, prWatch, finalChecks, viewWatch, issueTags, relay, rpc: { ...memoryHandlers(store, memory, inbox), ...boardHandlers({ store, board, inbox, answer }), ...settingsHandlers({ bb, store, onChange: (id) => invalidated.push(settingsTag(id)) }), ...openIssuesHandler({ store, board }), ...feedHandlers({ store, reader: createFeedReader(bb, store), inbox }), ...managerHandlers({ bb, store, chats, onChange: refreshCoordinators }), ...chats.handlers, ...questionHandlers(chatQuestions), ...attachmentHandlers(bb, store), ...notesHandlers(bb, store) } };
  }
  /** `turns`, whose every operation waits, once it holds its issue's turn, while turnsTaken says to hold it. */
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

  /** A reviewer that reports no findings as its turn starts, then ends its turn, as reviewers.reportAtOnce says. */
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
    /** How bb answers the next spawns; a test may change it between them. */
    spawns: api.behaviour,
    /** How bb answers the next sends; a test may change it between them. */
    sends: api.sends,
    /** What happens as bb answers a model lookup; a test may set it. */
    modelLookups: api.modelLookups,
    /** The providers bb lists, in its order; a test may replace them, or hold the reads of their models. */
    providers: catalog.providers,
    /** The inbox, as the tools and the verify step write to it. */
    get inbox() {
      return plugin.inbox;
    },
    /** The app's RPC handlers, as server.ts registers them. */
    get rpc() {
      return plugin.rpc;
    },
    /**
     * The started manager `id` gets its chat, as the Chat switch turns it on, and its work thread's
     * turn ends, having read the update that says so: from here on its coordinator's `threadId` is the
     * chat, and its work thread the one it runs in. Returns the chat.
     */
    async chatOn(id: CoordinatorId): Promise<string> {
      const { threadId } = await plugin.rpc.setChat({ coordinatorId: id, on: true });
      const { workThreadId } = openedStore.coordinator(id) ?? assert.fail(`${id} isn't started`);
      await this.call("crew_catch_up", {}, workThreadId);
      await world.idle(workThreadId, null);
      return threadId;
    },
    /** bb's side of the plugin's desks: the user sends and stops in a chat, and a test reads its turns as bb shows them. */
    desks: world.desks,
    /** The user starts a thread of their own on a desk from bb's new-thread picker, with `text` as its first message: no ticket, no chat. Returns it. */
    async startedOnDesk(deskId: string, text: string): Promise<string> {
      return (await api.threads.spawn({ projectId: "prj_1", providerId: deskId, environment: { type: "project-default" }, input: [{ type: "text", text, mentions: [] }] })).id;
    },
    /** The panel creates a regional manager named `name`, which waits, not started, for its goal; its id. */
    async createManager(name: string): Promise<CoordinatorId> {
      return coordinatorIdSchema.parse((await plugin.rpc.createCoordinator({ profile: profileNamed(name) })).coordinatorId);
    },
    /**
     * The panel creates a regional manager named `name` and sends `goal` (its name, unless given) from
     * bb's composer on its page, as `request` (newThreadRequest's, unless given), which starts it; with
     * `verify` false, its done handoffs go unverified. `inChat`: it starts as the start does now, in a
     * chat on a provider with a desk, and `threadId` is the thread the user opens; else in one visible
     * thread, as every manager started before this release did.
     */
    async startManager(name: string, { goal = name, verify = true, request = newThreadRequest(goal), inChat = false }: { goal?: string; verify?: boolean; request?: ComposerRequest; inChat?: boolean } = {}): Promise<{ coordinatorId: CoordinatorId; threadId: string }> {
      const coordinatorId = await this.createManager(name);
      if (!verify) verifyOff(storage, coordinatorId);
      if (inChat) return { coordinatorId, threadId: (await plugin.rpc.startCoordinator({ coordinatorId, request })).threadId };
      // why the spawn, not the start: a manager started before chats came with the start (0.56) runs in one visible thread, as most tests need it.
      const notStarted = openedStore.startOf(coordinatorId);
      if (notStarted?.kind !== "not-started") assert.fail(`${coordinatorId} is started already`);
      return { coordinatorId, threadId: await plugin.spawner.coordinator(coordinatorId, notStarted, request) };
    },
    /** The project's git remote as bb gives it; a test may change it between ticks. */
    project: environments.project,
    /** GitHub and gh as the PR watch reaches them; a test may change them between ticks. */
    github: forges.github,
    /** GitLab and glab as the PR watch reaches them; a test may change them between ticks. */
    gitlab: forges.gitlab,
    /** bb's git plugin as the PR watch and the own-tree watch reach it; a test may change it between reads. */
    git: environments.git,
    /** Files on bb's hosts, keyed `<hostId>:<absolute path>`: an agent's thread storage is /storage/<thread id> and its workspace /work/<environment id>, both on LOCAL_HOST. */
    hostFiles: environments.hostFiles,
    /** bb's environments as the plugin reads them; a test destroys one to remove its sandbox, changes the default branch, or holds the reads. */
    environments: environments.records,
    /** The project's repository, locally and on origin; a test deletes a local branch, as a person can. */
    repo: environments.repo,
    /** How bb provisions a new thread's environment; a test may hold it until after the spawn answers. */
    provisioning: environments.provisioning,
    /** The agent commits in its thread's environment: its head moves, and a worktree's branch checked out with it, as both are one ref. */
    commit(threadId: string, sha: string): void {
      environments.commit(world.environmentOf(threadId), sha);
    },
    /** The agent pushes the branch checked out in its thread's environment to origin, at its head; returns the branch. */
    push(threadId: string): string {
      const branch = environments.push(world.environmentOf(threadId));
      if (branch === null) throw new Error(`${threadId} has no branch checked out to push`);
      return branch;
    },
    /** How bb answers a read of a thread's turns; a test may hold it or make it fail. */
    turnEvents: api.turnEvents,
    /** How bb answers a delete of a queued message; a test may make it fail, or lose its answer. */
    queueDeletes: world.queueDeletes,
    /** How bb answers a read of a thread's queue; a test may make it fail, or act as bb reads one. */
    queueReads: api.queueReads,
    threadReads: api.threadReads,
    /** Every retry of a failed turn the plugin asked bb for. */
    retried: () => [...api.retries],
    /** How bb delivers a retry of a failed turn; a test may have it queue the retry. */
    retryDeliveries: api.retryDeliveries,
    /** How bb answers a listing of threads by id; a test may make it fail. */
    threadLists: api.threadLists,
    /** The issues' turns as operations take them; a test may hold an operation in its turn. */
    turnsTaken,
    /** How bb answers a stop; a test may hold it or make it fail. */
    stopRequests: api.stopRequests,
    /** The titles bb was asked to rename threads to, and each update it took; a test may hold the updates, or fail the next. */
    threadUpdates: api.threadUpdates,
    /** The threads the plugin asked bb to delete. */
    threadDeletes: api.threadDeletes,
    /** The user archives, unarchives or deletes a thread in bb's sidebar, through the same routes the plugin's calls reach, with their cascades and events. */
    sidebar: {
      archive: (threadId: string): Promise<void> => world.archiveTree(threadId),
      unarchive: (threadId: string): Promise<void> => api.threads.unarchive({ threadId }),
      delete: (threadId: string): Promise<void> => world.deleteTree(threadId, true),
      /** The user renames the thread from bb's sidebar. */
      rename: (threadId: string, title: string): void => void (world.fakeThread(threadId).title = title),
    },
    /** The time the next tick runs at; a test may move it on. */
    clock,
    /** How bb answers the plugin settling an ask; a test may make it refuse. */
    askAnswers: world.askAnswers,
    /** The schedule's once-a-minute pass, as server.ts runs it, at the clock's time. */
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
      // why: the issues' turns the pass started run on, unwaited for, as on the server; this fake answers them at once unless a test holds bb.
      await settled();
    },
    /**
     * bb reloads the plugin, as after a crash: the old modules are disposed and forgotten, with
     * whatever they were awaiting, and new ones are wired over the same database and bb.
     */
    reload(): void {
      disposers.splice(0).forEach((hook) => hook());
      world.clearHandlers();
      tools.clear();
      // why open it again: the reloaded plugin does, which runs the migrations it hasn't, as after an upgrade.
      openedStore = openStore(storage);
      plugin = wire();
    },
    /**
     * bb loads the plugin from this entry point, as it loads server.ts: over the SDK's fake plugin
     * host, whose bb is a whole BbPluginApi, with this fake bb's threads, providers, projects,
     * plugins and environments as its SDK; any other SDK call throws, naming itself. It runs beside
     * the harness's wiring, on a database of its own. The host's harness, to call what the entry
     * point registered and read it back.
     */
    load(entry: (bb: BbPluginApi) => void): FakePluginHarness {
      const host = createFakePluginHost({ pluginId: PLUGIN_ID, sdk: fakeBb.sdk, agentSkillIds: manifestSkillIds() });
      entry(host.bb);
      return host.harness;
    },
    /** A thread bb has, as the plugin can list it, and what it was spawned with. */
    thread: world.fakeThread,
    /** The environment bb provisioned for the thread; throws for one whose provisioning failed, which has none. */
    environment: world.environmentOf,
    /** How many threads bb has spawned. */
    spawned: api.spawned,
    /** Every message sent to a thread, in order. */
    sent: () => [...api.sent],
    /** The text of every doorbell sent to the regional manager's thread, queued ones included, in order: the plugin sends it nothing else. */
    doorbellsSent: (threadId: string) => api.sent.filter((args) => args.threadId === threadId).map(api.textOfInput),
    /** The thread of every send the plugin attempted, refused ones included, in order. */
    sendAttempts: () => [...api.attempted],
    /** An issue as its tab reads it: its feed, and each of its rounds with the body opening it reads. */
    async opened(coordinatorId: CoordinatorId, issueId: IssueId) {
      const feed = await plugin.rpc.issueFeed({ coordinatorId, issueId });
      const rounds = feed.entries.flatMap((entry) => (entry.kind === "round" ? [entry.round] : []));
      const keys = rounds.map(({ key }) => roundBodyKey(coordinatorId, issueId, roundKeySchema.parse(key)));
      const bodies = await plugin.rpc.roundBodies({ keys });
      return { feed, rounds: rounds.map((round, i) => ({ round, body: bodies[keys[i] ?? ""] ?? assert.fail(`no body of round ${round.number}`) })) };
    },
    /** Every RPC tag invalidated, in order. */
    invalidated: () => [...invalidated],
    /** Every warning the plugin logged, in order. */
    warnings: () => [...warnings],
    ...threadDriving(world),
    reviewers,
    /** The plugin is reloaded or disabled. */
    dispose: () => disposers.forEach((hook) => hook()),
    /** Which coordinators' memory a write changed, in order; each one invalidates its editor's reads. */
    memoryWrites: () => [...memoryWrites],
    /** How many times a ticket was newly bound. */
    bindings: () => bindings,
    /** The metadata a spawned thread was given. */
    metadataOf(threadId: string): Metadata {
      const value = world.metadata.get(threadId);
      if (value === undefined) throw new Error(`No thread ${threadId}`);
      return value;
    },
    /** bb's thread.created event, for a thread it made with these metadata. */
    async threadCreated(thread: ThreadRef, pluginMetadata: Metadata): Promise<void> {
      world.metadata.set(thread.id, pluginMetadata);
      await world.emit("thread.created", { thread });
    },
    /** What bb's configure resolution gives the thread, carrying these metadata. */
    configurationFor(threadId: string, pluginMetadata: PluginAgentConfigurationContext["pluginMetadata"]): PluginAgentConfiguration {
      if (configure === null) throw new Error("No configure callback");
      return configure(configurationContext(threadId, pluginMetadata));
    },
    /** Every tool the plugin registered, by name, with the description and parameters the agent reads and the instructions bb injects with it (null: none). */
    tools: () => [...tools].map(([name, { description, parameters, instructions }]) => ({ name, description, parameters, instructions })),
    /** Calls the tool as the thread's agent would; `signal` aborts as bb's does when the call is cancelled or the thread stopped. */
    async call(tool: string, input: unknown, threadId: string, signal: AbortSignal = new AbortController().signal): Promise<PluginAgentToolResult> {
      const registered = tools.get(tool);
      if (registered === undefined) throw new Error(`No tool ${tool}`);
      return registered.run(input, threadId, signal);
    },
  };
}

/** The skills the plugin's manifest declares, as bb reads them: each folder in the directories its bb.skills names. */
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

