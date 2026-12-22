import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ComposerRequest, Coordinator, coordinatorContract } from "../../../contract.ts";
import { messageOf } from "../../../error-text.ts";
import type { Execution } from "../../../model/agent/execution.ts";
import { backingOf, CHAT_STAYS, deskIdOf, noChatOn, type ChatProvider } from "../../../model/chat/desks.ts";
import type { PromptInputs } from "../../../model/chat/prompt-input.ts";
import { issueKeyOf } from "../../../model/issue/key/issue-key.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { isLive, threadsById } from "../../agents/threads.ts";
import { threadExecution, type ThreadExecutionBb } from "../../execution/thread-execution.ts";
import { serialBy } from "../../manager/in-turn.ts";
import { DISPLAY_NAME } from "../../../name.ts";
import { spawnRefused, type Spawner } from "../../spawn.ts";
import type { Relay } from "../relay/relay.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Store } from "../../store/store.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;
type Listed = Pick<Thread, "id" | "providerId" | "visibility" | "parentThreadId" | "archivedAt" | "deletedAt">;
type ThreadRef = { thread: { id: string } };

type ChatsBb = ThreadExecutionBb & {
  log: { warn(message: string): void };
  events: { on(event: "thread.archived" | "thread.unarchived" | "thread.deleted", handler: (payload: ThreadRef) => void): void };
  sdk: {
    threads: {
      list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<Listed[]>;
      get(args: { threadId: string }): Promise<Pick<Thread, "title">>;
      update(args: { threadId: string; visibility: "hidden" | "visible" } | { threadId: string; parentThreadId: string } | { threadId: string; title: string }): Promise<unknown>;
      queuedMessages: { list(args: { threadId: string }): Promise<readonly { id: string }[]> };
      archive(args: { threadId: string }): Promise<unknown>;
      unarchive(args: { threadId: string }): Promise<unknown>;
      delete(args: { threadId: string; childThreadsConfirmed: true }): Promise<unknown>;
    };
    projects: { get(args: { projectId: string }): Promise<{ name: string }> };
  };
};

type Deps = {
  bb: ChatsBb;
  store: Pick<Store, "coordinator" | "startOf" | "roleOfThread" | "agents" | "chat" | "chatOf" | "speaksInChat" | "chatThreadsOf" | "startsInChat" | "ensureChatTicket" | "discardUnboundChat" | "dropChat" | "listed" | "removeCoordinator">;
  spawner: Pick<Spawner, "coordinator" | "chat" | "discardUnbound">;
  relay: Pick<Relay, "closeChat" | "serially">;
  onChange(): void;
  onRemoved(id: CoordinatorId): void;
  onSwitchedOff(id: CoordinatorId): void;
  now(): number;
};

export type Chats = ReturnType<typeof createChats>;

export function createChats({ bb, store, spawner, relay, onChange, onRemoved, onSwitchedOff, now }: Deps) {
  const inTurn = serialBy<CoordinatorId>();

  const converge = (id: CoordinatorId): Promise<void> => inTurn(id, () => align(id));

  async function align(id: CoordinatorId): Promise<void> {
    const coordinator = store.coordinator(id);
    if (coordinator === null) return removeIfChatGone(id);
    const wanted = store.chatOf(id);
    if (wanted === null) return toOneThread(coordinator);
    const chat = wanted.threadId ?? (await spawnChat(coordinator, wanted.ticket));
    await toPair(coordinator, chat);
  }

  const start = (id: CoordinatorId, notStarted: { ticket: string; name: string }, request: ComposerRequest): Promise<string> =>
    inTurn(id, async () => {
      const backing = backingOf(request.providerId);
      await discardLostChat(id, backing === null ? null : deskIdOf(backing));
      if (backing === null) {
        store.discardUnboundChat(id);
        return spawner.coordinator(id, notStarted, request);
      }
      const deskId = deskIdOf(backing);
      const { input, sendAt, ...choices } = request;
      const project = await bb.sdk.projects.get({ projectId: request.projectId });
      const { ticket } = store.startsInChat(id, { projectId: request.projectId, issueKey: issueKeyOf(project.name), deskId, choices }, now());
      try {
        return await spawner.chat(ticket, { projectId: request.projectId, title: notStarted.name, deskId, model: request.model, reasoningLevel: request.reasoningLevel, input, ...(sendAt === undefined ? {} : { sendAt }) });
      } catch (error) {
        if (spawnRefused(error)) store.discardUnboundChat(id);
        throw error;
      }
    });

  async function discardLostChat(id: CoordinatorId, deskId: string | null): Promise<void> {
    const earlier = store.chatOf(id);
    if (earlier === null || earlier.threadId !== null || earlier.deskId === deskId) return;
    await spawner.discardUnbound(earlier.ticket);
  }

  async function opened(id: CoordinatorId): Promise<string> {
    await converge(id);
    const start = store.startOf(id);
    if (start?.kind !== "started") throw new Error(`${id} is started but has no thread.`);
    return start.threadId;
  }

  async function removeIfChatGone(id: CoordinatorId): Promise<void> {
    const outcome = await relay.serially(id, async (): Promise<"removed" | "kept" | "work-started"> => {
      if (store.coordinator(id) !== null) return "work-started";
      const chatThreadId = store.chatOf(id)?.threadId ?? null;
      if (chatThreadId === null || store.startOf(id)?.kind !== "started" || !(await isGone(chatThreadId))) return "kept";
      store.removeCoordinator(id);
      return "removed";
    });
    if (outcome === "removed") onRemoved(id);
    if (outcome === "work-started") await align(id);
  }

  async function toPair({ id, workThreadId }: Coordinator, chatThreadId: string): Promise<void> {
    const agents = agentThreadsOf(id);
    const chats = store.chatThreadsOf(id);
    const threads = await threadsById(bb, [workThreadId, ...chats, ...agents]);
    const chat = threads.get(chatThreadId);
    const work = threads.get(workThreadId);
    if (work === undefined || work.deletedAt !== null) return;
    if (chat === undefined || chat.deletedAt !== null) return deleteIfChatGone(chatThreadId, workThreadId, chats.filter((old) => old !== chatThreadId && isListed(threads.get(old))));
    if (work.visibility !== "hidden") await bb.sdk.threads.update({ threadId: workThreadId, visibility: "hidden" });
    if (chat.archivedAt === null) await moveAgents(agents, threads, { from: new Set([workThreadId, ...chats]), to: chatThreadId });
    if (chat.archivedAt !== null && work.archivedAt === null) await bb.sdk.threads.archive({ threadId: workThreadId });
    if (chat.archivedAt === null && work.archivedAt !== null) await bb.sdk.threads.unarchive({ threadId: workThreadId });
  }

  async function deleteIfChatGone(chatThreadId: string, workThreadId: string, oldChats: readonly string[]): Promise<void> {
    if (!(await isGone(chatThreadId))) return;
    for (const old of oldChats) await bb.sdk.threads.delete({ threadId: old, childThreadsConfirmed: true });
    if (await isGone(workThreadId)) return;
    await bb.sdk.threads.delete({ threadId: workThreadId, childThreadsConfirmed: true });
  }

  async function deleteChats(id: CoordinatorId): Promise<void> {
    const coordinator = store.coordinator(id);
    if (coordinator === null) return;
    if (!(await isGone(coordinator.workThreadId))) throw new Error(`The work thread ${coordinator.workThreadId} of ${id} is still there, so its chats stay.`);
    const chats = store.chatThreadsOf(id);
    const threads = await threadsById(bb, chats);
    for (const chat of chats) if (isListed(threads.get(chat))) await bb.sdk.threads.delete({ threadId: chat, childThreadsConfirmed: true });
  }

  async function isGone(threadId: string): Promise<boolean> {
    try {
      await bb.sdk.threads.get({ threadId });
      return false;
    } catch (error) {
      if (threadNotFoundSchema.safeParse(error).success) return true;
      throw error;
    }
  }

  async function toOneThread({ id, workThreadId }: Coordinator): Promise<void> {
    const agents = agentThreadsOf(id);
    const chats = store.chatThreadsOf(id);
    const threads = await threadsById(bb, [workThreadId, ...agents, ...chats]);
    const work = threads.get(workThreadId);
    if (work === undefined || work.deletedAt !== null) return;
    if (work.visibility !== "visible") await bb.sdk.threads.update({ threadId: workThreadId, visibility: "visible" });
    if (work.archivedAt === null) await moveAgents(agents, threads, { from: new Set(chats), to: workThreadId });
    for (const chatThreadId of chats) {
      const chat = threads.get(chatThreadId);
      if (chat !== undefined && isLive(chat)) await bb.sdk.threads.archive({ threadId: chatThreadId });
    }
  }

  const agentThreadsOf = (id: CoordinatorId): string[] => store.agents(id).flatMap(({ threadId }) => (threadId === null ? [] : [threadId]));

  async function moveAgents(agents: readonly string[], threads: ReadonlyMap<string, Listed>, { from, to }: { from: ReadonlySet<string>; to: string }): Promise<void> {
    for (const agent of agents) {
      const thread = threads.get(agent);
      if (isListed(thread) && thread.parentThreadId !== null && thread.parentThreadId !== to && from.has(thread.parentThreadId)) await bb.sdk.threads.update({ threadId: agent, parentThreadId: to });
    }
  }

  async function spawnChat(coordinator: Coordinator, ticket: string): Promise<string> {
    const { execution, backing } = await backedExecution(coordinator);
    const { title } = await bb.sdk.threads.get({ threadId: coordinator.workThreadId });
    return spawner.chat(ticket, { projectId: coordinator.projectId, title: title ?? "Regional manager", deskId: deskIdOf(backing), model: execution.model, reasoningLevel: execution.reasoningLevel, input: OPENING });
  }

  async function backedExecution({ workThreadId }: Coordinator): Promise<{ execution: Execution; backing: ChatProvider }> {
    const execution = await threadExecution(bb, workThreadId);
    if (execution === null) throw new Refusal({ code: "conflict", message: "The manager's thread has no turn on record yet. Try again once its first turn has started." });
    const backing = backingOf(execution.providerId);
    if (backing === null) throw new Refusal({ code: "conflict", message: noChatOn(execution.providerId) });
    return { execution, backing };
  }

  function startedManager(id: CoordinatorId): Coordinator {
    const coordinator = store.coordinator(id);
    if (coordinator !== null) return coordinator;
    if (store.speaksInChat(id)) throw new Refusal({ code: "conflict", message: CHAT_STAYS });
    throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
  }

  const record = (id: CoordinatorId, on: boolean): Promise<void> =>
    inTurn(id, async () => {
      const coordinator = startedManager(id);
      if (!on) {
        await readyToClose(id);
        return relay.closeChat(id, () => store.dropChat(id, now()));
      }
      if (store.chatOf(id) !== null) return;
      const { backing } = await backedExecution(coordinator);
      store.ensureChatTicket(id, deskIdOf(backing), now());
    });

  async function readyToClose(id: CoordinatorId): Promise<void> {
    const chat = store.chat(id);
    if (chat === null) return;
    const [listed, queued] = await Promise.all([threadsById(bb, [chat.threadId]), bb.sdk.threads.queuedMessages.list({ threadId: chat.threadId })]);
    if (listed.get(chat.threadId)?.archivedAt != null) throw new Refusal({ code: "conflict", message: "This manager is archived. Unarchive it in bb first, then turn its chat off." });
    if (queued.length > 0) throw new Refusal({ code: "conflict", message: stillToSend(queued.length) });
    await carryName(chat);
  }

  async function carryName({ threadId, workThreadId }: Chat): Promise<void> {
    const [{ title }, work] = await Promise.all([bb.sdk.threads.get({ threadId }), bb.sdk.threads.get({ threadId: workThreadId })]);
    if (title !== null && title !== work.title) await bb.sdk.threads.update({ threadId: workThreadId, title });
  }

  function managerOf(threadId: string): CoordinatorId | null {
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" || role?.kind === "coordinator" ? role.coordinatorId : null;
  }

  for (const event of ["thread.archived", "thread.unarchived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => {
      const id = managerOf(thread.id);
      if (id !== null) void converge(id).catch(warned(id));
    });
  }

  const warned = (id: CoordinatorId) => (error: unknown) =>
    bb.log.warn(`Could not align the threads of ${id}; the next tick tries again: ${messageOf(error)}`);

  const handlers: PluginRpcHandlers<Pick<typeof coordinatorContract, "setChat">> = {
    setChat: async ({ coordinatorId, on }) => {
      const opened = startedManager(coordinatorId).threadId;
      await record(coordinatorId, on);
      if (!on) onSwitchedOff(coordinatorId);
      await inTurn(coordinatorId, () =>
        align(coordinatorId).catch((error: unknown) => {
          if (startedManager(coordinatorId).threadId !== opened) return warned(coordinatorId)(error);
          if (on) store.discardUnboundChat(coordinatorId);
          throw error;
        }),
      );
      onChange();
      return { threadId: startedManager(coordinatorId).threadId };
    },
  };

  return {
    handlers,
    start,
    opened,
    deleteChats,
    async reconcile(): Promise<void> {
      for (const { id } of store.listed()) await converge(id).catch(warned(id));
    },
  };
}

const OPENING: PromptInputs = [{ type: "text", text: `[${DISPLAY_NAME}] This chat now presents its regional manager.`, visibility: "agent-only", mentions: [] }];

const stillToSend = (count: number): string =>
  `${count === 1 ? "A message" : `${count} messages`} in this chat ${count === 1 ? "is" : "are"} still waiting to send, queued or scheduled, and would reach nobody once the chat closes. Send ${count === 1 ? "it" : "them"} now or delete ${count === 1 ? "it" : "them"}, then turn the chat off.`;

const isListed = (thread: Listed | undefined): thread is Listed => thread !== undefined && thread.deletedAt === null;

const threadNotFoundSchema = z.object({ status: z.literal(404), code: z.literal("thread_not_found") });
