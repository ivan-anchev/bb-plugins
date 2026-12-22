import { messageOf } from "../../../error-text.ts";
import { stopping, type ChatState, type QueuedMessageId } from "../../../model/chat/chat-turn.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import { readsUsersMessage } from "../work-events.ts";
import { newKey, said } from "./said.ts";
import type { Settling } from "./settle.ts";
import type { RelayState } from "./state.ts";

const unconfirmed = (why: string): string => `I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: ${why}`;
const stillQueued = (left: number): string =>
  left === 1 ? "I couldn't take back your message from my work thread's queue, so I'll still read it." : `I couldn't take back ${left} of your messages from my work thread's queue, so I'll still read them.`;
const stuckQueued = (stuck: readonly string[]): string =>
  stuck.length === 1
    ? `bb gave up sending your message, and I couldn't take it out of my work thread's queue: ${stuck[0]}`
    : `bb gave up sending ${stuck.length} of your messages, and I couldn't take them out of my work thread's queue: ${stuck[0]}`;

export function createStopping(relay: RelayState, { apply, settle }: Pick<Settling, "apply" | "settle">) {
  const { bb } = relay;

  async function stop(threadId: string): Promise<void> {
    const id = await relay.managerOfChat(threadId);
    if (id === null) return;
    await relay.withChat(
      id,
      async (chat) => {
        if (!relay.isOpen(chat)) return;
        const began = relay.stateOf(chat);
        const { takeBack, stopWork } = stopping(began);
        const stuck = await settle(chat, null).catch((error: unknown) => {
          bb.log.warn(`Could not read ${chat.workThreadId} as the chat was stopped; Stop goes on from what the chat holds: ${messageOf(error)}`);
          return [];
        });
        const state = relay.stateOf(chat);
        const taken = await takeBackQueued(chat, takeBack.filter((row) => state.queued.has(row)));
        const reading = stopWork ? await readingNow(chat, began) : { reading: false, note: null };
        const unstopped = reading.reading ? await stopWorkTurn(chat) : null;
        const notes = [stuck.length === 0 ? null : stuckQueued(stuck), taken.note, reading.note, unstopped].filter((note) => note !== null);
        if (!state.open) return notes.length === 0 ? undefined : relay.ownTurn(chat.deskId, chat.threadId, [], notes.join(" "));
        if (notes.length > 0) relay.emit(chat.deskId, chat.threadId, said(newKey(), notes.join(" ")));
        apply(chat, { kind: "stopped", left: new Set(taken.left) });
      },
      undefined,
    );
  }

  async function takeBackQueued(chat: Chat, ids: readonly QueuedMessageId[]): Promise<{ left: readonly QueuedMessageId[]; note: string | null }> {
    const refused: { id: QueuedMessageId; why: string }[] = [];
    for (const queuedMessageId of ids) await bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId }).catch((error: unknown) => refused.push({ id: queuedMessageId, why: messageOf(error) }));
    const left = refused.map(({ id }) => id);
    if (refused.length === 0) return { left, note: null };
    try {
      const queue = new Set((await bb.sdk.threads.queuedMessages.list({ threadId: chat.workThreadId })).map(({ id }) => id));
      const unlisted = refused.find(({ id }) => !queue.has(id));
      return { left, note: unlisted === undefined ? stillQueued(left.length) : unconfirmed(unlisted.why) };
    } catch (error) {
      return { left, note: unconfirmed(messageOf(error)) };
    }
  }

  async function readingNow(chat: Chat, state: ChatState): Promise<{ reading: boolean; note: string | null }> {
    try {
      return { reading: await readsUsersMessage(bb, chat.workThreadId, state), note: null };
    } catch (error) {
      return { reading: false, note: `I couldn't confirm whether my work turn is reading your message, so I left it running: ${messageOf(error)}` };
    }
  }

  async function stopWorkTurn(chat: Chat): Promise<string | null> {
    try {
      await bb.sdk.threads.stop({ threadId: chat.workThreadId });
      return null;
    } catch (error) {
      return `I couldn't stop my work turn, so it may still answer you: ${messageOf(error)}`;
    }
  }

  return { stop };
}
