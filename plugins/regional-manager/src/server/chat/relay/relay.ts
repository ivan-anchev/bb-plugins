import { messageOf } from "../../../error-text.ts";
import { queuedMessageIdSchema } from "../../../model/chat/chat-turn.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { CurrentViews } from "../../issues/views/current-views.ts";
import { replyAnchors } from "../reply-anchor.ts";
import { createForwarding, type ModelPick, type SpawnWork } from "./forward.ts";
import { createNewsOut } from "./news.ts";
import { createReplies } from "./reply.ts";
import { createSettling, type Settling } from "./settle.ts";
import { createRelayState, type Input, type RelayBb, type RelayState, type RelayStore, type RowEvent } from "./state.ts";
import { createStopping } from "./stop.ts";

type Deps = {
  bb: RelayBb;
  store: RelayStore;
  views: Pick<CurrentViews, "whileCurrent">;
  bind(threadId: string): Promise<void>;
  spawnWork: SpawnWork;
  now(): number;
  refreshNote(id: string): void;
  signal: AbortSignal;
};

export type Relay = ReturnType<typeof createRelay>;

export function createRelay({ bb, store, views, bind, spawnWork, now, refreshNote, signal }: Deps) {
  const relay = createRelayState({ bb, store, bind, signal });
  const news = createNewsOut(relay, { views, now });
  const settling = createSettling(relay, news);
  const { message } = createForwarding(relay, settling, spawnWork);
  const { stop } = createStopping(relay, settling);
  const replies = createReplies(relay, settling, news, now);
  hearWorkThreads(relay, settling, replyAnchors(bb, store, refreshNote));

  return {
    attach: relay.attach,
    message: (deskId: string, threadId: string, input: Input, clientRequestId: string, pick: ModelPick): void => relay.unwaited(message(deskId, threadId, input, clientRequestId, pick)),
    stop,
    resumed: async (threadId: string): Promise<void> => {
      try {
        await relay.managerOfChat(threadId);
      } finally {
        relay.sessionStarted(threadId);
      }
    },
    async recovered(threadIds: readonly string[]): Promise<void> {
      threadIds.forEach(relay.forgetTurn);
      await Promise.all(threadIds.map((threadId) => relay.managerOfChat(threadId)));
    },
    wrote(id: CoordinatorId): void {
      if (store.owedPointers(id).length > 0) relay.unwaited(news.deliver(id));
    },
    ...replies,
    closeChat: news.closeChat,
    serially: <T>(id: CoordinatorId, act: () => T | Promise<T>): Promise<T> => relay.inTurn(id, act),
    async tick(): Promise<void> {
      for (const threadId of relay.held()) if (!relay.isManagersChat(threadId)) relay.forget(threadId);
      for (const threadId of relay.allToSettle()) {
        const role = store.roleOfThread(threadId);
        if (role?.kind !== "chat") continue;
        await relay
          .inTurn(role.coordinatorId, async () => {
            const chat = store.chat(role.coordinatorId);
            if (chat?.threadId === threadId && relay.toSettle(threadId)) await settling.settle(chat, null);
          })
          .catch((error: unknown) => bb.log.warn(`Could not settle the chat ${threadId}; the next tick tries again: ${messageOf(error)}`));
      }
      for (const id of store.managersWithNewsWaiting()) await news.deliver(id).catch((error: unknown) => bb.log.warn(`Could not send the waiting news of ${id}; the next tick tries again: ${messageOf(error)}`));
    },
  };
}

function hearWorkThreads(relay: RelayState, { apply, settle, settleUnwaited }: Settling, anchors: ReturnType<typeof replyAnchors>): void {
  const { bb } = relay;

  const heardOfRow =
    (kind: "dispatched" | "cancelled") =>
    ({ entry }: RowEvent): void => {
      const work = relay.chatOfWork(entry.threadId);
      if (work === null) return;
      const id = queuedMessageIdSchema.parse(entry.id);
      const settling = relay.withChat(
        work.id,
        async (chat) => {
          if (!relay.stateOf(chat).queued.has(id)) return;
          apply(chat, { kind, id });
          await settle(chat, null);
        },
        undefined,
      );
      relay.leftForTick(work.chat.threadId, settling);
    };

  bb.events.on("message.dispatched", heardOfRow("dispatched"));
  bb.events.on("message.cancelled", heardOfRow("cancelled"));
  bb.events.on("thread.idle", ({ thread }) => {
    const work = relay.chatOfWork(thread.id);
    if (work === null) return;
    relay.unwaited(anchors.atTurnEnd(thread.id));
    settleUnwaited(work.chat.threadId, work.id, null);
  });
  bb.events.on("thread.failed", ({ thread, error }) => {
    const work = relay.chatOfWork(thread.id);
    if (work !== null) settleUnwaited(work.chat.threadId, work.id, error);
  });
}
