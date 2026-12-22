// Tests only: what happens in bb's threads as a test drives it: a provider asks, a turn starts,
// writes, ends or fails, a message is queued, sent, claimed or deleted, background commands finish.
// Each happens as bb does it, and is announced as bb announces it.
import { DISPLAY_NAME } from "../../../name.ts";
import { settled } from "../helpers.ts";
import type { AskOrigin, FakeThreads, InteractionPayload } from "../fake-threads.ts";

export function threadDriving(world: FakeThreads) {
  const { queue, delivered, fakeThread, emit, ref, threadNow, starting, active, idle, endTurn, requestTurn, dispatchQueued, removeQueued, next } = world;
  return {
    /** The thread's provider, or a plugin's form (`origin`), asks a person something, as bb raises it: pending in the thread, which shows it waiting, and announced. */
    async ask(threadId: string, payload: InteractionPayload, origin: AskOrigin = { kind: "provider" }): Promise<void> {
      const thread = fakeThread(threadId);
      thread.asks.push({ id: world.nextAskId(), status: "pending", origin, payload });
      thread.hasPendingInteraction = true;
      thread.activityAt = world.clock.now;
      await emit("interaction.pending", { thread: ref(threadId), interaction: { payload } });
    },
    /** bb announces this event, and every handler has run. */
    emit,
    /** A thread this plugin made, as bb's events name it, with its status now. */
    ref,
    /**
     * Someone sends the thread a message, and bb starts a turn as it does: the thread moves to
     * starting, which only its thread event says, then to active, which bb announces.
     */
    async startTurn(threadId: string): Promise<void> {
      await starting(threadId);
      await active(threadId);
    },
    /** The first half of startTurn: a new turn is starting, and bb sends the thread's event with that status. */
    starting,
    /** The second half of startTurn: the turn is active, and bb announces it. */
    active,
    /** bb sends the thread's event with the thread as it is now, as it does every second while the thread works. */
    threadNow,
    /** The thread's turn ends, bb announces it with its last answer, and what the plugin started on hearing it, without waiting for it, has run. */
    idle,
    /**
     * bb measures the thread's latest turn again after it ended, at `usedTokens`, as claude-code's
     * provider does about a second later, and sends the thread's event for it.
     */
    async measuredAfterTurn(threadId: string, usedTokens: number): Promise<void> {
      const thread = fakeThread(threadId);
      const turnSeq = thread.turns.at(-1);
      if (turnSeq === undefined) throw new Error(`${threadId} has run no turn`);
      thread.usage = { usedTokens, modelContextWindow: thread.usage?.modelContextWindow ?? 0 };
      thread.measurement = { seq: next(), turnSeq, usedTokens };
      await threadNow(threadId);
      await settled();
    },
    /** The thread's turn ends with `answer` as its final answer, and bb's idle event for it never reaches the plugin, as during a reload. */
    endsUnheard(threadId: string, answer: string | null): void {
      endTurn(fakeThread(threadId), answer);
    },
    /** The thread's turn left a background command running, which bb doesn't count: the thread reads idle once its turn ends. */
    leavesBackground(threadId: string): void {
      fakeThread(threadId).background += 1;
    },
    /** The thread's background commands finish. As bb does (seen live), the provider then starts a new turn there, with no message, unless a stop ended them. */
    async backgroundFinishes(threadId: string): Promise<void> {
      const thread = fakeThread(threadId);
      if (thread.background === 0) return;
      thread.background = 0;
      await starting(threadId);
      await active(threadId);
    },
    /** The text of every message that reached the thread and started a turn, in order. */
    delivered: (threadId: string) => delivered.filter((message) => message.threadId === threadId).map((message) => message.text),
    /** The text of every doorbell that reached the thread and started a turn, in order. */
    doorbellsDelivered: (threadId: string) => delivered.filter((message) => message.threadId === threadId && message.text.startsWith(`[${DISPLAY_NAME}]`)).map((message) => message.text),
    /** The messages bb holds queued for the thread, oldest first. */
    queued: (threadId: string) => queue.filter((entry) => entry.threadId === threadId).map((entry) => entry.id),
    /** The user queues a message for the thread from bb's composer, as while it runs. */
    userQueues(threadId: string, text: string): void {
      queue.push({ id: world.nextQueuedId(), state: "queued", failureReason: null, initiator: "user", senderThreadId: null, originPluginId: null, content: [{ type: "text", text, mentions: [] }], threadId, text });
    },
    /** bb records a turn of the thread requested with `text`: by the user, or by this plugin, as its spawn's first message. */
    turnRequested(threadId: string, text: string, by: "user" | "plugin" = "user"): void {
      requestTurn(threadId, text, null, by);
    },
    /** The plugin wakes the thread with `text`, as its doorbells and reminders do: bb records the turn requested, agent-only so the thread shows it nobody, and starts it. */
    async woken(threadId: string, text: string): Promise<void> {
      requestTurn(threadId, text, null, "plugin", true);
      await starting(threadId);
      await active(threadId);
      delivered.push({ threadId, text });
    },
    /** Another thread, `senderThreadId`, messages the thread itself, as with `bb thread tell`: bb records the turn requested from it, naming no plugin, and starts it. */
    async messagedBy(threadId: string, senderThreadId: string, text: string): Promise<void> {
      requestTurn(threadId, text, senderThreadId);
      await starting(threadId);
      await active(threadId);
      delivered.push({ threadId, text });
    },
    /**
     * The thread's turn fails, as bb ends a Claude Code turn: the provider's error written with
     * `reason`, its turn/completed failed with none, the thread in error, and thread.failed
     * announced with the reason, as bb reads it from that error (`silently`: the announcement is
     * missed). `inEnd`: the provider wrote no error event, so the reason is only in the turn's
     * turn/completed, and bb announces the failure with none.
     */
    async turnFailed(threadId: string, reason: string, { silently = false, inEnd = false } = {}): Promise<void> {
      const thread = fakeThread(threadId);
      if (!inEnd) thread.errors.push({ seq: next(), detail: reason });
      endTurn(thread, null);
      const end = thread.ends.at(-1);
      if (end !== undefined) thread.failedEnds.set(end, inEnd ? reason : null);
      thread.status = "error";
      if (!silently) await emit("thread.failed", { thread: ref(threadId), error: inEnd ? null : reason });
      await settled();
    },
    /** The thread's running turn writes a message: its own, or a nested agent's under a tool call; and `tools` tool calls after it. */
    wrote(threadId: string, text: string, { nested = false, tools = 0 }: { nested?: boolean; tools?: number } = {}): void {
      const thread = fakeThread(threadId);
      thread.messages.push({ seq: next(), text, ...(nested ? { nested: true as const } : {}) });
      for (let n = 0; n < tools; n++) thread.tools.push(next());
    },
    /** bb sends a queued message and announces it; `silently`: the announcement is missed, as during a reload; `steer`: sent now into the running turn, as bb's Send now does while one runs. */
    async dispatch(queuedMessageId: string, { silently = false, steer = false } = {}): Promise<void> {
      const entry = queue.find((each) => each.id === queuedMessageId);
      if (entry === undefined) throw new Error(`Nothing queued as ${queuedMessageId}`);
      await dispatchQueued(entry, silently, steer);
    },
    /** bb claims a queued message to send it, and runs its dispatch hooks: the queue no longer lists it, and nothing is recorded yet. `dispatch` finishes sending it. */
    claim(queuedMessageId: string): void {
      const entry = queue.find((each) => each.id === queuedMessageId);
      if (entry === undefined) throw new Error(`Nothing queued as ${queuedMessageId}`);
      Object.assign(entry, { state: "claimed" });
    },
    /** The user deletes a queued message from the thread's queue, as from bb's queued card: bb removes it and announces it cancelled. */
    async userDeletes(queuedMessageId: string): Promise<void> {
      await removeQueued(queuedMessageId);
      await settled();
    },
    /** bb fails to send a queued message and spends its retries, leaving it in the queue for the user. */
    exhaust(queuedMessageId: string): void {
      const entry = queue.find((message) => message.id === queuedMessageId);
      if (entry === undefined) throw new Error(`Nothing queued as ${queuedMessageId}`);
      Object.assign(entry, { state: "failed_exhausted", failureReason: "The provider exited before the turn started" });
    },
  };
}
