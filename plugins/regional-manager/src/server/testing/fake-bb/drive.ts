import { DISPLAY_NAME } from "../../../name.ts";
import { settled } from "../helpers.ts";
import type { AskOrigin, FakeThreads, InteractionPayload } from "../fake-threads.ts";

export function threadDriving(world: FakeThreads) {
  const { queue, delivered, fakeThread, emit, ref, threadNow, starting, active, idle, endTurn, requestTurn, dispatchQueued, removeQueued, next } = world;
  return {
    async ask(threadId: string, payload: InteractionPayload, origin: AskOrigin = { kind: "provider" }): Promise<void> {
      const thread = fakeThread(threadId);
      thread.asks.push({ id: world.nextAskId(), status: "pending", origin, payload });
      thread.hasPendingInteraction = true;
      thread.activityAt = world.clock.now;
      await emit("interaction.pending", { thread: ref(threadId), interaction: { payload } });
    },
    emit,
    ref,
    async startTurn(threadId: string): Promise<void> {
      await starting(threadId);
      await active(threadId);
    },
    starting,
    active,
    threadNow,
    idle,
    async measuredAfterTurn(threadId: string, usedTokens: number): Promise<void> {
      const thread = fakeThread(threadId);
      const turnSeq = thread.turns.at(-1);
      if (turnSeq === undefined) throw new Error(`${threadId} has run no turn`);
      thread.usage = { usedTokens, modelContextWindow: thread.usage?.modelContextWindow ?? 0 };
      thread.measurement = { seq: next(), turnSeq, usedTokens };
      await threadNow(threadId);
      await settled();
    },
    endsUnheard(threadId: string, answer: string | null): void {
      endTurn(fakeThread(threadId), answer);
    },
    leavesBackground(threadId: string): void {
      fakeThread(threadId).background += 1;
    },
    async backgroundFinishes(threadId: string): Promise<void> {
      const thread = fakeThread(threadId);
      if (thread.background === 0) return;
      thread.background = 0;
      await starting(threadId);
      await active(threadId);
    },
    delivered: (threadId: string) => delivered.filter((message) => message.threadId === threadId).map((message) => message.text),
    doorbellsDelivered: (threadId: string) => delivered.filter((message) => message.threadId === threadId && message.text.startsWith(`[${DISPLAY_NAME}]`)).map((message) => message.text),
    queued: (threadId: string) => queue.filter((entry) => entry.threadId === threadId).map((entry) => entry.id),
    userQueues(threadId: string, text: string): void {
      queue.push({ id: world.nextQueuedId(), state: "queued", failureReason: null, initiator: "user", senderThreadId: null, originPluginId: null, content: [{ type: "text", text, mentions: [] }], threadId, text });
    },
    turnRequested(threadId: string, text: string, by: "user" | "plugin" = "user"): void {
      requestTurn(threadId, text, null, by);
    },
    async woken(threadId: string, text: string): Promise<void> {
      requestTurn(threadId, text, null, "plugin", true);
      await starting(threadId);
      await active(threadId);
      delivered.push({ threadId, text });
    },
    async messagedBy(threadId: string, senderThreadId: string, text: string): Promise<void> {
      requestTurn(threadId, text, senderThreadId);
      await starting(threadId);
      await active(threadId);
      delivered.push({ threadId, text });
    },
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
    wrote(threadId: string, text: string, { nested = false, tools = 0 }: { nested?: boolean; tools?: number } = {}): void {
      const thread = fakeThread(threadId);
      thread.messages.push({ seq: next(), text, ...(nested ? { nested: true as const } : {}) });
      for (let n = 0; n < tools; n++) thread.tools.push(next());
    },
    async dispatch(queuedMessageId: string, { silently = false, steer = false } = {}): Promise<void> {
      const entry = queue.find((each) => each.id === queuedMessageId);
      if (entry === undefined) throw new Error(`Nothing queued as ${queuedMessageId}`);
      await dispatchQueued(entry, silently, steer);
    },
    claim(queuedMessageId: string): void {
      const entry = queue.find((each) => each.id === queuedMessageId);
      if (entry === undefined) throw new Error(`Nothing queued as ${queuedMessageId}`);
      Object.assign(entry, { state: "claimed" });
    },
    async userDeletes(queuedMessageId: string): Promise<void> {
      await removeQueued(queuedMessageId);
      await settled();
    },
    exhaust(queuedMessageId: string): void {
      const entry = queue.find((message) => message.id === queuedMessageId);
      if (entry === undefined) throw new Error(`Nothing queued as ${queuedMessageId}`);
      Object.assign(entry, { state: "failed_exhausted", failureReason: "The provider exited before the turn started" });
    },
  };
}
