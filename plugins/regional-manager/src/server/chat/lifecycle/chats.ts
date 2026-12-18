// A manager's two threads, and its crew, kept together. A manager started on a provider with a desk
// starts in a chat, and its work thread starts hidden behind it as the chat passes on its first
// message (chat/relay.ts); the Chat switch records what the user wants of any manager after (a chat
// ticket, or none); and one converge brings bb to match it, the chat leading: on, the chat is
// spawned, the work thread hidden behind it, the agents nested under the chat, the work thread
// archived exactly when the chat is, and deleted once the chat is; off, the work thread is visible
// again with its agents under it, and every chat it had is archived. bb links neither thread to the
// other (a lifecycle owner can't be set on a thread that exists), so the converge is the link. It is
// derived from what the store and bb hold each time, every step skipped when bb shows it done, so it
// runs on every tick and on each archive, unarchive and delete of a manager's thread, and a run that
// stopped halfway is finished by the next.
import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ComposerRequest, Coordinator, coordinatorContract } from "../../../contract.ts";
import type { Execution } from "../../../model/agent/execution.ts";
import { backingOf, CHAT_STAYS, deskIdOf, noChatOn, type ChatProvider } from "../../../model/chat/desks.ts";
import type { PromptInputs } from "../../../model/chat/prompt-input.ts";
import { issueKeyOf } from "../../../model/issue/key/issue-key.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { threadsById } from "../../agents/threads.ts";
import { threadExecution, type ThreadExecutionBb } from "../../execution/thread-execution.ts";
import { serialBy } from "../../manager/in-turn.ts";
import { DISPLAY_NAME } from "../../../name.ts";
import { spawnRefused, type Spawner } from "../../spawn.ts";
import type { Relay } from "../relay.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Store } from "../../store/store.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;
/** A thread as the converge reads it from bb's list. */
type Listed = Pick<Thread, "id" | "providerId" | "visibility" | "parentThreadId" | "archivedAt" | "deletedAt">;
type ThreadRef = { thread: { id: string } };

/** The parts of bb the converge uses, down to the fields it reads. */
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
  /** The managers' list changed: the thread the user opens a manager in is another now. */
  onChange(): void;
  /** A manager was removed with everything it owns, as its chat was deleted before it had a work thread. */
  onRemoved(id: CoordinatorId): void;
  /** The switch went off: the manager's chat-switched update is recorded, and it is woken to read it. */
  onSwitchedOff(id: CoordinatorId): void;
  now(): number;
};

export type Chats = ReturnType<typeof createChats>;

export function createChats({ bb, store, spawner, relay, onChange, onRemoved, onSwitchedOff, now }: Deps) {
  // why one path per manager: the switch and each converge read bb and act on it, and two must never interleave their awaits.
  const inTurn = serialBy<CoordinatorId>();

  /** Brings the manager's threads to what its chat ticket says, in its serial path; nothing for a manager that is gone. */
  const converge = (id: CoordinatorId): Promise<void> => inTurn(id, () => align(id));

  /** Brings the manager's threads to what its chat ticket says; one started in a chat with no work thread yet only goes with its chat; nothing for a manager that is gone. Run in its serial path. */
  async function align(id: CoordinatorId): Promise<void> {
    const coordinator = store.coordinator(id);
    if (coordinator === null) return removeIfChatGone(id);
    const wanted = store.chatOf(id);
    if (wanted === null) return toOneThread(coordinator);
    const chat = wanted.threadId ?? (await spawnChat(coordinator, wanted.ticket));
    await toPair(coordinator, chat);
  }

  // ---- the start ---------------------------------------------------------------------------------
  /**
   * Starts a manager not started yet, as its goal arrives from its page, in its serial path. On a
   * provider with a desk: in a chat alone, the goal its first message, at the time it is scheduled
   * for if any; the relay starts the work thread as the chat passes on its first message
   * (chat/relay.ts), on the composer's choices kept here. A chat bb refuses refuses the start and
   * leaves no ticket, so the manager is not started and its page keeps its goal; one whose answer is
   * lost leaves its ticket for a start sent again, which finds the chat bb made, or spawns it;
   * sent again on another provider, it deletes that chat first. Returns the chat.
   * On any other provider: one visible thread, as before chats.
   */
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
        // why only when bb answered no: an answer lost on the way may follow a chat bb made, which a start sent again finds under the ticket.
        if (spawnRefused(error)) store.discardUnboundChat(id);
        throw error;
      }
    });

  /**
   * Deletes the chat bb made for an earlier start whose answer was lost, when this start, on
   * `deskId` (null: a provider with no desk), takes its ticket back: one on another desk. Nothing
   * when the manager has no unbound chat ticket, or one on this desk, whose chat this start finds.
   */
  async function discardLostChat(id: CoordinatorId, deskId: string | null): Promise<void> {
    const earlier = store.chatOf(id);
    if (earlier === null || earlier.threadId !== null || earlier.deskId === deskId) return;
    await spawner.discardUnbound(earlier.ticket);
  }

  /** A started manager's threads converged, as a start sent again finds it: the thread the user opens it in, its chat for one started in a chat. */
  async function opened(id: CoordinatorId): Promise<string> {
    await converge(id);
    const start = store.startOf(id);
    if (start?.kind !== "started") throw new Error(`${id} is started but has no thread.`);
    return start.threadId;
  }

  /**
   * Removes a manager started in a chat, which has no work thread yet, once bb says its chat is
   * gone: the user deleted the manager the only way they see it, as deleting a running manager's
   * threads removes it (agents.ts remove). Nothing for any other manager. why in the relay's serial
   * path: the chat's first message starts the work thread there, and a removal decided as it starts
   * would leave it running with no manager; one that bound meanwhile is converged as a pair, which
   * deletes it with the chat.
   */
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

  // ---- on: the pair ------------------------------------------------------------------------------
  /** The chat leading: deleted takes the work thread with it; else the work thread hidden, the agents under the chat, archived as the chat is. */
  async function toPair({ id, workThreadId }: Coordinator, chatThreadId: string): Promise<void> {
    const agents = agentThreadsOf(id);
    const chats = store.chatThreadsOf(id);
    const threads = await threadsById(bb, [workThreadId, ...chats, ...agents]);
    const chat = threads.get(chatThreadId);
    const work = threads.get(workThreadId);
    if (work === undefined || work.deletedAt !== null) return;
    if (chat === undefined || chat.deletedAt !== null) return deleteIfChatGone(chatThreadId, workThreadId, chats.filter((old) => old !== chatThreadId && isListed(threads.get(old))));
    // why only under a live chat: bb refuses an archived parent, and the archive took the agents with it.
    if (work.visibility !== "hidden") await bb.sdk.threads.update({ threadId: workThreadId, visibility: "hidden" });
    if (chat.archivedAt === null) await moveAgents(agents, threads, { from: new Set([workThreadId, ...chats]), to: chatThreadId });
    // why the chat leads: it is the thread the user archives and unarchives; bb's cascade from each then takes their children.
    if (chat.archivedAt !== null && work.archivedAt === null) await bb.sdk.threads.archive({ threadId: workThreadId });
    if (chat.archivedAt === null && work.archivedAt !== null) await bb.sdk.threads.unarchive({ threadId: workThreadId });
  }

  /**
   * Once bb says the chat is gone, deletes the manager's `oldChats` (those the switch closed), then
   * its work thread: the user deleted the manager the only way they see it, and the agents'
   * reconcile then removes its rows. Deletes can't be undone, so two reads guard them, each by
   * itself and just before:
   * - the chat's: only bb answering that the chat is not found leads to any delete;
   * - the work thread's, just before its own delete: one bb no longer has is left alone.
   * Either read failing otherwise throws, and deletes nothing more. why the old chats first: the
   * work thread's delete goes with the manager's rows, after which no chat of it is known.
   */
  async function deleteIfChatGone(chatThreadId: string, workThreadId: string, oldChats: readonly string[]): Promise<void> {
    if (!(await isGone(chatThreadId))) return;
    for (const old of oldChats) await bb.sdk.threads.delete({ threadId: old, childThreadsConfirmed: true });
    if (await isGone(workThreadId)) return;
    await bb.sdk.threads.delete({ threadId: workThreadId, childThreadsConfirmed: true });
  }

  /**
   * Deletes every chat the manager had that bb still has, once bb says its work thread is gone: the
   * user deleted that thread, as from its split, and a chat left behind would have no manager. why
   * outside the manager's serial path: the converge's own delete of the work thread leads here
   * through bb's event, and waiting on that path would wait on itself; it reads bb first and
   * deletes only what is there, so running beside a converge changes nothing.
   */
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

  // ---- off: one thread ---------------------------------------------------------------------------
  /** The work thread visible again, its agents back under it, and every chat the manager had archived, after the agents left it. */
  async function toOneThread({ id, workThreadId }: Coordinator): Promise<void> {
    const agents = agentThreadsOf(id);
    const chats = store.chatThreadsOf(id);
    const threads = await threadsById(bb, [workThreadId, ...agents, ...chats]);
    const work = threads.get(workThreadId);
    if (work === undefined || work.deletedAt !== null) return;
    if (work.visibility !== "visible") await bb.sdk.threads.update({ threadId: workThreadId, visibility: "visible" });
    if (work.archivedAt === null) await moveAgents(agents, threads, { from: new Set(chats), to: workThreadId });
    for (const chatThreadId of chats) if (isLive(threads.get(chatThreadId))) await bb.sdk.threads.archive({ threadId: chatThreadId });
  }

  // ---- shared steps ------------------------------------------------------------------------------
  /** Every agent thread the manager has had, bound, ended ones included: bb keeps each under the manager's threads until it is deleted. */
  const agentThreadsOf = (id: CoordinatorId): string[] => store.agents(id).flatMap(({ threadId }) => (threadId === null ? [] : [threadId]));

  /**
   * Moves each agent thread bb still has (archived ones too, which stay archived) under one of the
   * manager's threads in `from` to `to`, a live thread. why only those: an agent the user moved
   * under a thread of their own stays where they put it. why archived ones: an agent left under a
   * chat the switch closed would go with that chat if the user deleted it.
   */
  async function moveAgents(agents: readonly string[], threads: ReadonlyMap<string, Listed>, { from, to }: { from: ReadonlySet<string>; to: string }): Promise<void> {
    for (const agent of agents) {
      const thread = threads.get(agent);
      if (isListed(thread) && thread.parentThreadId !== null && thread.parentThreadId !== to && from.has(thread.parentThreadId)) await bb.sdk.threads.update({ threadId: agent, parentThreadId: to });
    }
  }

  /** Spawns the chat under its ticket, titled as the manager, on its work thread's model, its first message the plugin's own line; refused for a provider with no desk. */
  async function spawnChat(coordinator: Coordinator, ticket: string): Promise<string> {
    const { execution, backing } = await backedExecution(coordinator);
    const { title } = await bb.sdk.threads.get({ threadId: coordinator.workThreadId });
    return spawner.chat(ticket, { projectId: coordinator.projectId, title: title ?? "Regional manager", deskId: deskIdOf(backing), model: execution.model, reasoningLevel: execution.reasoningLevel, input: OPENING });
  }

  /** What the manager's work thread runs on, and the provider its chat runs in front of; refused for a provider with no desk. */
  async function backedExecution({ workThreadId }: Coordinator): Promise<{ execution: Execution; backing: ChatProvider }> {
    const execution = await threadExecution(bb, workThreadId);
    if (execution === null) throw new Refusal({ code: "conflict", message: "The manager's thread has no turn on record yet. Try again once its first turn has started." });
    const backing = backingOf(execution.providerId);
    if (backing === null) throw new Refusal({ code: "conflict", message: noChatOn(execution.providerId) });
    return { execution, backing };
  }

  /** The started manager; refused when there is none, or when it was started in a chat that hasn't passed its first message on, which keeps it in that chat until it does. */
  function startedManager(id: CoordinatorId): Coordinator {
    const coordinator = store.coordinator(id);
    if (coordinator !== null) return coordinator;
    if (store.speaksInChat(id)) throw new Refusal({ code: "conflict", message: CHAT_STAYS });
    throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
  }

  /**
   * Records the switch, in the manager's serial path: on, a chat ticket on the desk of its
   * provider; off, none, with the update that tells it, once the chat is ready to close and its
   * waiting news is posted there.
   */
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

  /**
   * Readies the manager's chat to close: refused while bb lists it archived, or while bb holds a
   * message in it still to send; then its name, which a rename in bb's sidebar may have changed,
   * carried to the work thread, which names the manager once the chat closes. Nothing for a
   * manager with no chat bound.
   */
  async function readyToClose(id: CoordinatorId): Promise<void> {
    const chat = store.chat(id);
    if (chat === null) return;
    const [listed, queued] = await Promise.all([threadsById(bb, [chat.threadId]), bb.sdk.threads.queuedMessages.list({ threadId: chat.threadId })]);
    // why: the archive took the agents with it, and bb refuses an archived parent, so none could move back under the work thread; the chat the switch closes would keep them, and deleting it would delete them.
    if (listed.get(chat.threadId)?.archivedAt != null) throw new Refusal({ code: "conflict", message: "This manager is archived. Unarchive it in bb first, then turn its chat off." });
    // why: bb would send them to the closed chat, which the manager no longer reads.
    if (queued.length > 0) throw new Refusal({ code: "conflict", message: stillToSend(queued.length) });
    await carryName(chat);
  }

  /** Names the work thread as the chat is named now, when the two differ. */
  async function carryName({ threadId, workThreadId }: Chat): Promise<void> {
    const [{ title }, work] = await Promise.all([bb.sdk.threads.get({ threadId }), bb.sdk.threads.get({ threadId: workThreadId })]);
    if (title !== null && title !== work.title) await bb.sdk.threads.update({ threadId: workThreadId, title });
  }

  /** The manager whose chat or work thread the thread is; null for any other thread. */
  function managerOf(threadId: string): CoordinatorId | null {
    const role = store.roleOfThread(threadId);
    return role?.kind === "chat" || role?.kind === "coordinator" ? role.coordinatorId : null;
  }

  // why each of the pair's lifecycle events converges at once: the user archived, unarchived or deleted the chat, and the work thread follows it now, not at the next tick.
  for (const event of ["thread.archived", "thread.unarchived", "thread.deleted"] as const) {
    bb.events.on(event, ({ thread }) => {
      const id = managerOf(thread.id);
      if (id !== null) void converge(id).catch(warned(id));
    });
  }

  /** Logs a converge that failed: the next tick runs it again. */
  const warned = (id: CoordinatorId) => (error: unknown) =>
    bb.log.warn(`Could not align the threads of ${id}; the next tick tries again: ${error instanceof Error ? error.message : String(error)}`);

  const handlers: PluginRpcHandlers<Pick<typeof coordinatorContract, "setChat">> = {
    setChat: async ({ coordinatorId, on }) => {
      const opened = startedManager(coordinatorId).threadId;
      await record(coordinatorId, on);
      if (!on) onSwitchedOff(coordinatorId);
      await inTurn(coordinatorId, () =>
        align(coordinatorId).catch((error: unknown) => {
          // why not thrown once the switch moved the thread the user opens the manager in: they go to the new one, and the tick retries the rest.
          if (startedManager(coordinatorId).threadId !== opened) return warned(coordinatorId)(error);
          // why: a switch on refused before its chat bound leaves the manager as it was; a ticket left would have a tick spawn the chat later, with nobody there to see it.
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
    /** The tick's pass: every started manager converged, one whose chat waits for its first message included, each failure logged for the next tick. */
    async reconcile(): Promise<void> {
      for (const { id } of store.listed()) await converge(id).catch(warned(id));
    },
  };
}

/** The first message of a chat the switch gave a manager: the plugin's, shown to nobody; the relay answers it with the chat's first words (chat/relay.ts). */
const OPENING: PromptInputs = [{ type: "text", text: `[${DISPLAY_NAME}] This chat now presents its regional manager.`, visibility: "agent-only", mentions: [] }];

/** Why the chat can't close while bb holds `count` messages in it still to send. */
const stillToSend = (count: number): string =>
  `${count === 1 ? "A message" : `${count} messages`} in this chat ${count === 1 ? "is" : "are"} still waiting to send, queued or scheduled, and would reach nobody once the chat closes. Send ${count === 1 ? "it" : "them"} now or delete ${count === 1 ? "it" : "them"}, then turn the chat off.`;

/** Whether bb lists the thread, and not as deleted. */
const isListed = (thread: Listed | undefined): thread is Listed => thread !== undefined && thread.deletedAt === null;

/** Whether bb lists the thread neither archived nor deleted. */
const isLive = (thread: Listed | undefined): thread is Listed => thread !== undefined && thread.archivedAt === null && thread.deletedAt === null;

/** bb's answer for a thread it doesn't have, or has deleted (requirePublicThread, bb 0.52). */
const threadNotFoundSchema = z.object({ status: z.literal(404), code: z.literal("thread_not_found") });
