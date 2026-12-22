// Stop in a manager's chat: takes back what is still queued of the user's in the work thread, and
// stops only a work turn reading the user's message.
import { messageOf } from "../../../error-text.ts";
import { stopping, type ChatState, type QueuedMessageId } from "../../../model/chat/chat-turn.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import { readsUsersMessage } from "../work-events.ts";
import { newKey, said } from "./said.ts";
import type { Settling } from "./settle.ts";
import type { RelayState } from "./state.ts";

/** What Stop says when bb couldn't confirm it took back a message of the user's. */
const unconfirmed = (why: string): string => `I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: ${why}`;
/** What Stop says of the user's messages it couldn't take back from the work thread's queue. */
const stillQueued = (left: number): string =>
  left === 1 ? "I couldn't take back your message from my work thread's queue, so I'll still read it." : `I couldn't take back ${left} of your messages from my work thread's queue, so I'll still read them.`;
/** What Stop says of the user's messages bb gave up sending that it couldn't take out of the work thread's queue, with bb's word on the first. */
const stuckQueued = (stuck: readonly string[]): string =>
  stuck.length === 1
    ? `bb gave up sending your message, and I couldn't take it out of my work thread's queue: ${stuck[0]}`
    : `bb gave up sending ${stuck.length} of your messages, and I couldn't take them out of my work thread's queue: ${stuck[0]}`;

export function createStopping(relay: RelayState, { apply, settle }: Pick<Settling, "apply" | "settle">) {
  const { bb } = relay;

  /**
   * Stop in the chat: takes back the user's messages still queued in the work thread, stops the work
   * thread only when a read shows a request of theirs unended, and leaves any other running turn
   * alone; then ends the chat's turn as interrupted. It settles the chat first, so a request of
   * theirs that ended unread is accounted for. why it always ends: bb ends the turn whatever the desk
   * answers, so what couldn't be taken back, taken out or confirmed is said in the chat.
   */
  async function stop(threadId: string): Promise<void> {
    const id = await relay.managerOfChat(threadId);
    if (id === null) return;
    await relay.withChat(
      id,
      async (chat) => {
        if (!relay.isOpen(chat)) return;
        // why the chat as Stop began: the settle may close the turn (bb gave up on one row), clearing its floor, while the work thread still reads a later message and other rows are still the user's to take back.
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

  /**
   * Deletes each message from the work thread's queue: bb's answer confirms one it took back. The
   * ones bb refused stay the chat's, and what it says of them comes from the queue read again:
   * listed, they'll still be read; else, or when the queue can't be read, it couldn't confirm.
   */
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

  /**
   * Whether a read during this Stop shows a request of the user's after the floor unended, so the
   * running work turn reads their message. why a read, not the floor alone: a failed read may have
   * left the floor behind an ended request, with a wake running now. With no read, it leaves the
   * running turn alone and says so.
   */
  async function readingNow(chat: Chat, state: ChatState): Promise<{ reading: boolean; note: string | null }> {
    try {
      return { reading: await readsUsersMessage(bb, chat.workThreadId, state), note: null };
    } catch (error) {
      return { reading: false, note: `I couldn't confirm whether my work turn is reading your message, so I left it running: ${messageOf(error)}` };
    }
  }

  /** Stops the work thread's running turn; what to say when bb refused (null: stopped). */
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
