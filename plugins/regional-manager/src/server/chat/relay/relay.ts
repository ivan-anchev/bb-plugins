// The relay between a manager's chat and its work thread. It forwards what the user sends, holds the
// chat's turn open (bb's Working and Stop) while the manager reads it (forward.ts), posts the
// manager's crew_reply that answers it, sends a wake's crew_reply as news, a message of its own, at
// once unless a message of the user's is being answered (reply.ts, news.ts), and, as each work turn
// that read one of the user's messages ends, posts that turn's last words when the manager said
// nothing for it, closing the chat's turn once nothing of the user's waits or is read (settle.ts).
// Stop takes back what is still queued and stops only a work turn reading the user's message
// (stop.ts). What bb announces of a queue row (sent, removed) is applied as a fact, with no read;
// then every signal and the tick settle the chat. Every operation on one manager's chat runs
// through one serial path, and reads the chat only once it holds it (state.ts).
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
  /** The manager's issues as viewed now: a question at an issue's cap lapses as its issue closes, and its pointer with it. */
  views: Pick<CurrentViews, "whileCurrent">;
  /** Binds a thread from the ticket in its metadata, as bb's spawn answer would (spawn.ts): a chat's first turn can come before that answer. */
  bind(threadId: string): Promise<void>;
  spawnWork: SpawnWork;
  now(): number;
  /** The app's read of the note `id` is stale: its anchor, where Show in work thread opens, was just found (contract.ts noteTag). */
  refreshNote(id: string): void;
  /** Aborts as the plugin is disposed: what the relay remembers goes with it. */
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
    /** What the user sent in a chat, handled unwaited for: bb waits on the bridge only for acceptance. */
    message: (deskId: string, threadId: string, input: Input, clientRequestId: string, pick: ModelPick): void => relay.unwaited(message(deskId, threadId, input, clientRequestId, pick)),
    stop,
    /**
     * bb resumed a desk thread's session, as after a restart or a reload: the chat it is comes back
     * from the store (bound from its ticket, if bb's answer to its spawn never bound it). Nothing of
     * the relay's memory carries over but a refusal, which the store keeps for Continue.
     */
    resumed: async (threadId: string): Promise<void> => {
      // why bound first: the tick forgets the session of a thread that is no manager's chat, as an unbound one would read.
      try {
        await relay.managerOfChat(threadId);
      } finally {
        relay.sessionStarted(threadId);
      }
    },
    /** bb restarted or reloaded the desk: it ends these chats' open turns as interrupted, and the relay forgets them, then restores each chat from the store. */
    async recovered(threadIds: readonly string[]): Promise<void> {
      threadIds.forEach(relay.forgetTurn);
      await Promise.all(threadIds.map((threadId) => relay.managerOfChat(threadId)));
    },
    /**
     * The store wrote the manager's facts: when its chat now owes a pointer to a question asked on
     * one of its issues, the pointer goes out as soon as it is due, unwaited for. why on every write,
     * not on each way of asking: the store marks the question as it is asked, whoever asks it (the
     * manager, or the plugin at an issue's cap), so no way of asking has a step to remember.
     */
    wrote(id: CoordinatorId): void {
      if (store.owedPointers(id).length > 0) relay.unwaited(news.deliver(id));
    },
    ...replies,
    closeChat: news.closeChat,
    /**
     * Runs `act` in the manager's serial path, where its chat's first message starts its work
     * thread: none starts while it runs, and one whose start began has bound before it runs.
     */
    serially: <T>(id: CoordinatorId, act: () => T | Promise<T>): Promise<T> => relay.inTurn(id, act),
    /**
     * The tick: a chat its manager no longer has, deleted, closed or replaced by a new one, is
     * forgotten, with all the relay holds of it, its session included. Then each chat with anything
     * open, waiting or standing, or a signal it couldn't settle, settles from bb's state, each on its
     * own: one that can't be read leaves the rest settled. Then each manager's waiting news goes out
     * if it is due.
     */
    async tick(): Promise<void> {
      // why outside the serial path: a message to a chat its manager no longer has is answered as closed before the relay holds anything of it (message).
      for (const threadId of relay.held()) if (!relay.isManagersChat(threadId)) relay.forget(threadId);
      // why only these: a chat whose turn closed failed, with nothing open or waiting, has nothing to settle.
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
      // why every tick: a read event missed, or a restart, must only delay waiting news.
      for (const id of store.managersWithNewsWaiting()) await news.deliver(id).catch((error: unknown) => bb.log.warn(`Could not send the waiting news of ${id}; the next tick tries again: ${messageOf(error)}`));
    },
  };
}

/** bb's signals about each chat's work thread: every one settles the chat, and a turn's end anchors its replies. */
function hearWorkThreads(relay: RelayState, { apply, settle, settleUnwaited }: Settling, anchors: ReturnType<typeof replyAnchors>): void {
  const { bb } = relay;

  /**
   * bb's word of a row in a work thread's queue: applied to its chat as a fact, in the chat's serial
   * path with no read, then settled, when the chat waits on that row. why found by the row's
   * thread, not by the rows the chat waits on now: the send that queued it may still hold the path,
   * and the fact must wait for it.
   */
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
    // why unwaited: the chat's turn never waits on anchoring, and a reply anchoring missed is tried again at the next idle.
    relay.unwaited(anchors.atTurnEnd(thread.id));
    settleUnwaited(work.chat.threadId, work.id, null);
  });
  bb.events.on("thread.failed", ({ thread, error }) => {
    const work = relay.chatOfWork(thread.id);
    if (work !== null) settleUnwaited(work.chat.threadId, work.id, error);
  });
}
