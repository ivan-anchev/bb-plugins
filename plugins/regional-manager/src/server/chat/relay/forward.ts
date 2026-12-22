// The user's side of the chat: what they send is forwarded to the work thread, moved to their pick
// first, and holds the chat's turn open while the manager reads it. A work-thread failure ends the
// chat's turn; Continue retries it through bb, and the relay never sends, reorders or re-queues
// anything in the work thread's queue: bb holds a failed thread's queue by design and drains it once
// the retried turn completes. Continue under a turn that failed on a message bb refused, or one the
// relay didn't see fail (after a reload), sends nothing and says so: the user sends the message
// again. A manager started in a chat has no work thread until its chat passes on a message of the
// user's: that message spawns it, hidden, as its first (spawn.ts work), and every later one is sent
// to it. bb's notices never start it. A spawn bb refuses ends the chat's turn failed, and Continue,
// or the next message, starts it.
import type { experimental_PluginServerBridgeTurnStartParams as TurnStart } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { messageOf } from "../../../error-text.ts";
import { queuedMessageIdSchema, type Delivery, type Row } from "../../../model/chat/chat-turn.ts";
import { isManagerLevel } from "../../../model/chat/desks.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { spawnRefused } from "../../spawn.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import { continueOf, ensureReadable, isBbNotice, originalOf, requestBound } from "../work-events.ts";
import { newKey, said, type Delta } from "./said.ts";
import type { Settling } from "./settle.ts";
import type { Input, RelayState } from "./state.ts";

/** The model and reasoning level the chat's picker sent the message on: bb's, as it lists them for the desk (desk.ts). */
export type ModelPick = Pick<TurnStart["options"], "model" | "reasoningLevel">;
/** How bb took a message for the work thread, as the relay's send answers it. */
type Sent = Awaited<ReturnType<RelayState["bb"]["sdk"]["threads"]["send"]>>;
/** A manager's chat as its thread stands, with or without a work thread. */
type ChatThread = Pick<Chat, "coordinatorId" | "threadId" | "deskId">;

/** Spawns and binds the work thread of a manager started in a chat with `input`, its first message, on `pick` (spawn.ts work). */
export type SpawnWork = (id: CoordinatorId, input: Input, pick: ModelPick) => Promise<string>;

/** A chat's first words: its spawn's message is the plugin's, and only says the chat opened. */
const OPENED = "I'll talk with you here from now on. My history, and what I do between your messages, stay in my work thread: open it with Work thread, above the composer.";
/** The answer in a chat its manager closed: the user turned its chat off, and maybe on again in a new one. */
const CLOSED = "This chat is closed, so your manager doesn't read what you send here. Open it from Regional Managers to talk to it.";
/** Continue's answer under a turn that failed on a message bb refused for the work thread. */
const NEVER_REACHED = "Your message never reached me, so Continue sent nothing to my work thread. Send it again to pass it on.";
/** What to do when the relay can't tell whether the user's message reached the work thread: it may wait in bb's queue there. */
const LOOK_FIRST = "Check my work thread: if your message isn't there or queued, send it again.";
/** Continue's answer when the relay holds nothing of the failed turn, as after a reload or a restart. */
const FORGOTTEN = `I can't tell what this Continue is for any more, so I sent nothing to my work thread. ${LOOK_FIRST}`;
/** What the chat says, ending its turn failed, when bb refused to start the work thread of a manager started in it. */
const workUnstarted = (why: string): string => `I couldn't start my work thread to read your message: ${why}. Press Continue to try again, or send it again.`;
/** What the chat says, ending its turn failed, when bb's answer to the work thread's spawn was lost: Continue finds a thread bb made, and spawns one only if there is none. */
const workUnconfirmed = (why: string): string => `I couldn't confirm that my work thread started to read your message: ${why}. Press Continue to check, and start it if it didn't.`;
/** Continue's answer when bb won't let the relay read what it is. */
const continueUnread = (why: string): string => `I couldn't tell what this Continue is for, so I sent nothing to my work thread: ${why}. ${LOOK_FIRST}`;
/** Where a work thread's reading starts as a chat's message spawns it: its first request, that message, and every one after. */
const WHOLE_LOG = 0;
/** The answer in a thread on a desk that is no manager's chat, as one started from bb's new-thread picker. */
const NOT_A_CHAT = "This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it.";

export function createForwarding(relay: RelayState, { apply, settle }: Pick<Settling, "apply" | "settle">, spawnWork: SpawnWork) {
  const { bb, store } = relay;

  /** What the user sent in the chat on `deskId`, on `pick`: forwarded to the work thread, moved to that pick first, which holds the chat's turn open. */
  async function message(deskId: string, threadId: string, input: Input, clientRequestId: string, pick: ModelPick): Promise<void> {
    const accepted: Delta = { kind: "input.accepted", clientRequestId };
    const id = await relay.managerOfChat(threadId);
    if (id === null) return relay.ownTurn(deskId, threadId, [accepted], NOT_A_CHAT);
    await relay.inTurn(id, async () => {
      // why a chat of the manager's that isn't its chat: the user turned the chat off, or off and on again, which closed it.
      if (store.chatOf(id)?.threadId !== threadId) return relay.ownTurn(deskId, threadId, [accepted], CLOSED);
      relay.sessionStarted(threadId);
      const chat = store.chat(id);
      // why bb's own notices go no further, and never start a work thread: the one a chat gets is that a thread moved under it (chat/lifecycle/chats.ts).
      // why only accepted into an open turn: bb steers it into the turn reading the user's message, which must stay open until that turn ends.
      if (await isBbNotice(bb, threadId, input, clientRequestId)) return relay.emit(deskId, threadId, chat !== null && relay.isOpen(chat) ? [accepted] : [accepted, { kind: "turn.open" }, { kind: "turn.boundary", status: "completed" }]);
      if (chat === null) return startWork({ coordinatorId: id, threadId, deskId }, accepted, () => startingInput(threadId, input, clientRequestId), pick);
      if (!isPluginOnly(input)) {
        relay.emit(deskId, threadId, [accepted]);
        apply(chat, { kind: "asked" });
        return forward(chat, pick, "message", () => sendAnew(chat, input));
      }
      // why the plugin's own text is either: the chat's spawn message, as the switch gives a chat, or bb's Continue of a failed turn.
      // why a read bb refuses is said, not thrown: bb ends the Continue's turn only on what the desk says.
      const retry = await continueOf(bb, threadId, clientRequestId).catch((error: unknown) => continueUnread(messageOf(error)));
      if (typeof retry === "string") return relay.ownTurn(deskId, threadId, [accepted], retry);
      if (retry === null) return relay.ownTurn(deskId, threadId, [accepted], OPENED);
      const declined = declinedContinue(chat);
      if (declined !== null) return relay.ownTurn(deskId, threadId, [accepted], declined);
      relay.emit(deskId, threadId, [accepted]);
      await forward(chat, pick, "continue", () => continued(chat, () => originalOf(bb, threadId, retry)));
    });
  }

  /**
   * Starts the work thread of a manager started in its chat, which has none yet, as the chat passes
   * on a message of the user's: spawned with that message (`inputOf`), on `pick`, the model and level
   * the chat's picker sent it on (none: the start's), and the chat's turn then reads it from that
   * first request, open until the work turn that read it ends. A spawn bb refuses ends the chat's
   * turn failed, saying why; Continue under it, or the user's next message, starts it again with its own.
   */
  async function startWork(thread: ChatThread, accepted: Delta, inputOf: () => Promise<Input>, pick: ModelPick): Promise<void> {
    relay.emit(thread.deskId, thread.threadId, [accepted]);
    const unstarted = await spawnedWork(thread, inputOf, pick);
    if (unstarted !== null) {
      bb.log.warn(`Could not start the work thread of ${thread.coordinatorId}: ${unstarted}`);
      return relay.emit(thread.deskId, thread.threadId, [{ kind: "turn.open" }, ...said(newKey(), unstarted), { kind: "turn.boundary", status: "failed", error: { message: unstarted } }]);
    }
    const chat = store.chat(thread.coordinatorId);
    if (chat === null) throw new Error(`The work thread of ${thread.coordinatorId} was spawned but isn't bound.`);
    apply(chat, { kind: "forwarded", delivery: { kind: "sent", after: WHOLE_LOG } });
    await settle(chat, null);
  }

  /**
   * Spawns the work thread with the message `inputOf` reads, on `pick`; what the chat says when it
   * didn't start (null: it is bound, reading the message). why the binding is read after a spawn
   * that threw: bb's thread.created binds a thread whose spawn answer was lost on the way, and it
   * reads the message now. One bb answered no to never started; one whose answer was lost may have,
   * so the chat says only that it couldn't confirm it.
   */
  async function spawnedWork(thread: ChatThread, inputOf: () => Promise<Input>, pick: ModelPick): Promise<string | null> {
    let input: Input;
    try {
      if (pick.reasoningLevel !== undefined && !isManagerLevel(pick.reasoningLevel)) throw new Error(`a manager doesn't run on ${pick.reasoningLevel} reasoning. Pick Medium or higher in the chat's picker.`);
      input = await inputOf();
      ensureReadable(input);
    } catch (error) {
      return workUnstarted(messageOf(error));
    }
    try {
      await spawnWork(thread.coordinatorId, input, pick);
      return null;
    } catch (error) {
      if (store.chat(thread.coordinatorId) !== null) return null;
      return spawnRefused(error) ? workUnstarted(messageOf(error)) : workUnconfirmed(messageOf(error));
    }
  }

  /**
   * The message a work thread still to start is spawned with: the user's own, as the desk handed it
   * over; for bb's Continue under a start that failed, the message it re-submits. A Continue bb
   * won't let the relay read, or whose message it no longer lists, is refused, said as the start's failure.
   */
  async function startingInput(threadId: string, input: Input, clientRequestId: string): Promise<Input> {
    if (!isPluginOnly(input)) return input;
    const retry = await continueOf(bb, threadId, clientRequestId);
    const original = retry === null ? null : await originalOf(bb, threadId, retry);
    if (original === null) throw new Error("bb no longer shows the message this retries, so send it again");
    return original;
  }

  /**
   * Why Continue sends nothing to the work thread, said instead; null: it continues. why nothing on
   * a refused message: it never reached the work thread, and bb's Continue names the chat's last
   * request, which a work turn may already have answered. why nothing on a turn the relay didn't
   * close as failed since it started, as after a reload: it no longer holds what that turn read, or
   * what bb still queues of it.
   */
  function declinedContinue(chat: Chat): string | null {
    if (relay.stateOf(chat).refused !== null) return NEVER_REACHED;
    return relay.closedFailed(chat.threadId) ? null : FORGOTTEN;
  }

  /** A seq of the work thread every request bb records from now on comes after. Read before a send or retry, as bb's answer names no seq for a queued row or a retry. */
  const boundOf = (chat: Chat): Promise<number> => requestBound(bb, chat.workThreadId);

  const send = (chat: Chat, input: Input): Promise<Sent> => bb.sdk.threads.send({ threadId: chat.workThreadId, input, mode: "queue-if-active" });

  /** Sends the user's message to the work thread as a request of its own, behind any turn it runs. */
  async function sendAnew(chat: Chat, input: Input): Promise<Delivery> {
    ensureReadable(input);
    const after = await boundOf(chat);
    return deliveryOf(await send(chat, input), { kind: "message", after });
  }

  /**
   * bb's Continue under a chat turn a failure closed: bb retries the failed work turn while that
   * failure still stands (it continues it, or sends its message again when the provider never took
   * it), and drains the user's queued messages once it completes; once the work thread has moved
   * on, the message the user's Continue names, read then with `original`, is sent again as they
   * wrote it.
   */
  async function continued(chat: Chat, original: () => Promise<Input | null>): Promise<Delivery> {
    const blocked = relay.stateOf(chat).blockedBy;
    const after = await boundOf(chat);
    const row: Row = blocked?.read === false ? { kind: "wake" } : { kind: "message", after };
    const retried = blocked === null ? null : await retryFailed(chat, blocked.request, row);
    if (retried !== null) return retried;
    const input = await original();
    if (input === null) throw new Error("bb no longer shows the message this retries, so send it again.");
    return deliveryOf(await send(chat, input), { kind: "message", after });
  }

  /** bb's retry of the work thread's failed turn by its request, the chat waiting on it as `row`; null: bb answers it no longer stands, as the work thread moved on. */
  async function retryFailed(chat: Chat, turnRequestId: string, row: Row): Promise<Delivery | null> {
    try {
      const retried = await bb.sdk.threads.retry({ threadId: chat.workThreadId, turnRequestId });
      if (retried.delivery === "queued") return { kind: "queued", id: queuedMessageIdSchema.parse(retried.queuedMessageId), row };
      return row.kind === "message" ? { kind: "sent", after: row.after } : { kind: "ahead" };
    } catch (error) {
      if (noFailedTurnSchema.safeParse(error).success) return null;
      throw error;
    }
  }

  /**
   * Moves the work thread to the user's pick, then passes their message on to it with `deliver`,
   * behind any turn it runs, and holds the chat's turn open for it. A pick bb refuses for the work
   * thread passes nothing on. `what`: a new message of the user's, which bb's refusal of leaves a
   * refusal Continue takes no further; or a Continue's retry, whose failure leaves the failed work
   * turn for the next Continue to retry.
   */
  async function forward(chat: Chat, pick: ModelPick, what: "message" | "continue", deliver: () => Promise<Delivery>): Promise<void> {
    try {
      await picked(chat, pick);
      apply(chat, { kind: "forwarded", delivery: await deliver() });
    } catch (error) {
      // why said in the chat: bb refused the message, so no work turn will answer it; any turn open goes on for the messages before it.
      // why a message before the failed boundary: bb's failure row shows no reason (bb 0.52), and Continue on it sends the message again.
      const why = `I couldn't pass that on to my work thread: ${messageOf(error)}`;
      if (relay.isOpen(chat)) relay.emit(chat.deskId, chat.threadId, said(newKey(), why));
      else relay.emit(chat.deskId, chat.threadId, [{ kind: "turn.open" }, ...said(newKey(), why), { kind: "turn.boundary", status: "failed", error: { message: why } }]);
      if (what === "message") apply(chat, { kind: "refused", reason: why });
    }
  }

  /**
   * The work thread runs on the user's pick from now on. why its update, not the send's options: bb
   * keeps only a thread's own model as it wakes, so the plugin's wakes after this message run on the
   * pick too. why every message, picked or not: bb sends the chat's model with each, and an update
   * to the model the work thread runs on changes nothing. why a level below Medium is refused: no
   * manager runs on one; the picker offers none, but `bb thread tell --model` can send any.
   */
  async function picked(chat: Chat, { model, reasoningLevel }: ModelPick): Promise<void> {
    if (reasoningLevel !== undefined && !isManagerLevel(reasoningLevel)) throw new Error(`a manager doesn't run on ${reasoningLevel} reasoning. Pick Medium or higher in the chat's picker.`);
    if (model === undefined) return;
    await bb.sdk.threads.update({ threadId: chat.workThreadId, model, ...(reasoningLevel === undefined ? {} : { reasoningLevel }) });
  }

  return { message };
}

/**
 * How bb took the message: recorded at once, or into the work thread's queue as `row`. A send bb
 * recorded nothing for leaves nothing to answer, so it is refused as not passed on.
 */
function deliveryOf(sent: Sent, row: Extract<Row, { kind: "message" }>): Delivery {
  if (sent.delivery === "queued") return { kind: "queued", id: queuedMessageIdSchema.parse(sent.queuedMessage.id), row };
  if (sent.messageSequence === null) throw new Error("bb recorded no message for it.");
  return { kind: "sent", after: sent.messageSequence - 1 };
}

/** bb's answer to a retry of a failed turn that no longer stands: the thread moved on, or never failed (requireFailedTurn, bb 0.52). */
const noFailedTurnSchema = z.object({ status: z.literal(409), code: z.literal("no_failed_turn") });

/** Whether every part of the input is the plugin's own text, which bb shows nobody: a chat's spawn message (chats.ts). */
const isPluginOnly = (input: Input): boolean => input.every((part) => part.type === "text" && part.visibility === "agent-only");
