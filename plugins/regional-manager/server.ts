import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { boardTag, needsYouTag, settingsTag, COORDINATORS_TAG, issueTag, memoryTag, noteTag, privateContract, publishedContract } from "./src/contract.ts";
import { AVATAR_SETTINGS, avatarArtOf } from "./src/model/profile/avatar-art.ts";
import type { CoordinatorId, Role } from "./src/model/role.ts";
import { registerAgentTools } from "./src/server/agents/agent-tools.ts";
import { createAgents } from "./src/server/agents/agents.ts";
import { createChats } from "./src/server/chat/lifecycle/chats.ts";
import { registerDesks } from "./src/server/chat/desk.ts";
import { createChatQuestions, questionHandlers } from "./src/server/chat/questions/chat-questions.ts";
import { createRelay } from "./src/server/chat/relay/relay.ts";
import { registerReplyTool } from "./src/server/chat/reply/reply-tool.ts";
import { answerWorkThreadQuestions } from "./src/server/chat/work-asks.ts";
import { defaultBranchReader, placementFactsReader } from "./src/server/agents/environments.ts";
import { forwardThreadEvents } from "./src/server/agents/events/thread-events.ts";
import { watchTurnEnds } from "./src/server/agents/events/turn-end.ts";
import { answerer } from "./src/server/board/answer.ts";
import { boardHandlers, openIssuesHandler } from "./src/server/board/board-rpc.ts";
import { settingsHandlers } from "./src/server/manager/settings-rpc.ts";
import { createBoard } from "./src/server/board/board.ts";
import { needsYouCounts } from "./src/server/board/needs-you.ts";
import { createFeedReader } from "./src/server/feed/feed-reader.ts";
import { feedHandlers } from "./src/server/feed/feed-rpc.ts";
import { issueTagPublisher } from "./src/server/feed/issue-tags.ts";
import { createInbox } from "./src/server/inbox/inbox.ts";
import { coordinatorsHandler } from "./src/server/manager/coordinators-rpc.ts";
import { managerHandlers } from "./src/server/manager/manager-rpc.ts";
import { watchOwnTree } from "./src/server/inbox/own-tree-watch.ts";
import { compactionReading, watchCompactedContext } from "./src/server/manager/compaction-watch.ts";
import { watchAgentThreads } from "./src/server/inbox/thread-watch.ts";
import { registerIssueTools } from "./src/server/issues/issue-tools.ts";
import { issueTurns } from "./src/server/issues/issue-turns.ts";
import { createIssues } from "./src/server/issues/issues.ts";
import { currentViews } from "./src/server/issues/views/current-views.ts";
import { pluginInstance } from "./src/server/lifetime.ts";
import { watchViews } from "./src/server/issues/views/view-watch.ts";
import { openMemoryRoot } from "./src/server/memory/memory-files.ts";
import { memoryHandlers } from "./src/server/memory/memory-rpc.ts";
import { createReview } from "./src/server/review/review.ts";
import { registerReviewTool } from "./src/server/review/review-tool.ts";
import { registerRoles } from "./src/server/roles.ts";
import { createSpawner } from "./src/server/spawn.ts";
import { openStore } from "./src/server/store/store.ts";
import { toldWrites } from "./src/server/store/told-writes.ts";
import { registerCommentTool } from "./src/server/feed/comment-tool.ts";
import { registerCrewTools } from "./src/server/tools/crew-tools.ts";
import { registerHandoffTool } from "./src/server/tools/handoff-tool.ts";
import { attachmentCopier, imageCopier } from "./src/server/attachments/copy-in.ts";
import { attachmentRoute } from "./src/server/attachments/attachment-route.ts";
import { attachmentHandlers } from "./src/server/attachments/open-attachment.ts";
import { notesHandlers } from "./src/server/chat/reply/notes-rpc.ts";
import { ATTACHMENT_ROUTE } from "./src/model/attachment.ts";
import { createFinalChecks } from "./src/server/verify/final-check/final-checks.ts";
import { registerVerdictTool } from "./src/server/verify/verdict-tool.ts";
import { createVerify } from "./src/server/verify/verify.ts";
import { runHostCli } from "./src/server/watch/host-command.ts";
import { createPrWatch } from "./src/server/watch/pr-watch.ts";

export default function plugin(host: BbPluginApi): void {
  const instance = pluginInstance(host);
  const { bb } = instance;
  const settings = bb.settings.define(AVATAR_SETTINGS);
  const written = toldWrites(openStore(bb.storage));
  const store = instance.bind(written.store);
  const memory = openMemoryRoot(bb.storage.database().name, store, (id) => bb.rpc.experimental_invalidate([memoryTag(id)]));
  bb.log.info(`Memory files are in ${memory.dir}`);
  const refreshBoard = (id: CoordinatorId) => {
    bb.rpc.experimental_invalidate([boardTag(id)]);
    issueTags.publish(id);
  };
  const refreshCoordinators = () => bb.rpc.experimental_invalidate([COORDINATORS_TAG]);
  const onChange = (id: CoordinatorId) => {
    refreshBoard(id);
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
  function onBound(role: Role): void {
    if (role.kind === "coordinator") return refreshCoordinators();
    if (role.kind !== "chat") return onChange(role.coordinatorId);
    refreshCoordinators();
    inbox.recorded(role.coordinatorId);
  }
  const spawner = createSpawner(bb, store, memory, onBound);
  const board = createBoard(bb, store);
  const needsYou = needsYouCounts({ current: (id) => viewWatch.current(id), publish: (id) => bb.rpc.experimental_invalidate([needsYouTag(id)]) });
  const issueTags = issueTagPublisher({ store, invalidate: (tags) => bb.rpc.experimental_invalidate(tags) });
  const compacted = compactionReading({ bb, store });
  const inbox = createInbox({ bb, store, memory, reading: compacted, onChange });
  const views = currentViews({ bb, store });
  const viewWatch = watchViews({ bb, store, views, inbox, publish: (id) => issueTags.publish(id), observed: needsYou.observed, now: Date.now });
  const relay = createRelay({ bb, store, views, bind: spawner.bindByMetadata, spawnWork: spawner.work, now: Date.now, refreshNote: (id) => bb.rpc.experimental_invalidate([noteTag(id)]), signal: instance.signal });
  written.tell((id) => {
    viewWatch.changed(id);
    relay.wrote(id);
  });
  const answer = answerer({ store, inbox, views });
  const chatQuestions = createChatQuestions({ bb, store, relay, answer });
  const turns = issueTurns(instance.signal);
  const prWatch = createPrWatch({ bb, store, inbox, run: runHostCli, now: Date.now });
  const chats = createChats({ bb, store, spawner, relay, onChange: refreshCoordinators, onRemoved, onSwitchedOff: (id) => inbox.recorded(id), now: Date.now });
  const agents = createAgents({ bb, store, spawner, inbox, memory, turns, prs: prWatch, placementFacts: placementFactsReader(bb, store), onChange, deleteChats: chats.deleteChats, onRemoved });
  const issues = createIssues({ bb, store, views, onChange });
  const review = createReview({ bb, store, spawner, memory, turns, now: Date.now });
  const verify = createVerify({ bb, store, spawner, review, memory, inbox, turns, now: Date.now });
  const finalChecks = createFinalChecks({ bb, store, views, turns, verify, defaultBranch: defaultBranchReader(bb, store), now: Date.now });

  registerRoles(bb, store);
  registerDesks(bb, relay, chatQuestions);
  registerReplyTool(bb, { store, relay, copyImages: imageCopier(bb) });
  answerWorkThreadQuestions(bb, store);
  registerCrewTools(bb, { store, inbox, memory, board, answer, onChange: refreshBoard, copyImages: imageCopier(bb), spoke: relay.endedQuietly, chatQuestions });
  registerIssueTools(bb, { store, issues });
  registerAgentTools(bb, { store, agents });
  registerHandoffTool(bb, { store, verify, prs: prWatch, copyIn: attachmentCopier(bb) });
  registerCommentTool(bb, { store, inbox, turns });
  registerReviewTool(bb, { store, review });
  registerVerdictTool(bb, { store, verify, copyIn: attachmentCopier(bb) });
  const threadEvents = forwardThreadEvents(bb, { store, agents, verify, onChange, refreshBoard, refreshIssue: (id, issueId) => bb.rpc.experimental_invalidate([issueTag(id, issueId)]) });
  watchAgentThreads({ bb, store, inbox });
  const turnEnds = watchTurnEnds({ bb, store, inbox, verify, turns });
  watchOwnTree({ bb, store, inbox });
  watchCompactedContext({ bb, store, reading: compacted });
  bb.background.schedule("watch", "* * * * *", async () => {
    await chats.reconcile();
    await agents.reconcile().catch((error: unknown) => bb.log.warn(`Could not reconcile the agents; the next tick tries again: ${messageOf(error)}`));
    await turnEnds.reconcile().catch((error: unknown) => bb.log.warn(`Could not judge the agents' turns; the next tick tries again: ${messageOf(error)}`));
    await prWatch.tick(Date.now()).catch((error: unknown) => bb.log.warn(`Could not read the issues' pull requests; the next tick tries again: ${messageOf(error)}`));
    await finalChecks.tick().catch((error: unknown) => bb.log.warn(`Could not read which final checks are due; the next tick tries again: ${messageOf(error)}`));
    await verify.reconcile().catch((error: unknown) => bb.log.warn(`Could not reconcile the verifiers; the next tick tries again: ${messageOf(error)}`));
    await viewWatch.tick();
    await relay.tick().catch((error: unknown) => bb.log.warn(`Could not check the chats' open turns; the next tick tries again: ${messageOf(error)}`));
    for (const { id } of store.coordinators()) issueTags.publish(id);
    await inbox.tick(Date.now());
  });

  bb.http.route("GET", ATTACHMENT_ROUTE, attachmentRoute(store));

  bb.rpc.register(
    publishedContract,
    { ...coordinatorsHandler({ store, avatarArt: async () => avatarArtOf(await settings.get()) }), ...openIssuesHandler({ store, board }) },
    { experimental_discoverable: true, experimental_description: "The regional managers, and each started one's open work." },
  );
  bb.rpc.register(privateContract, {
    primaryHost: async () => ({ hostId: (await bb.sdk.system.config()).primaryHostId }),
    ...managerHandlers({ bb, store, chats, onChange: refreshCoordinators }),
    ...chats.handlers,
    ...questionHandlers(chatQuestions),
    ...boardHandlers({ store, board, needsYou, inbox, answer }),
    ...settingsHandlers({ bb, store, onChange: (id) => bb.rpc.experimental_invalidate([settingsTag(id)]) }),
    ...feedHandlers({ store, reader: createFeedReader(bb, store), inbox }),
    ...memoryHandlers(store, memory, inbox),
    ...attachmentHandlers(bb, store),
    ...notesHandlers(bb, store),
  });
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
