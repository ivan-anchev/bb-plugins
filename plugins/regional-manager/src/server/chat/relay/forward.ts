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

export type ModelPick = Pick<TurnStart["options"], "model" | "reasoningLevel">;
type Sent = Awaited<ReturnType<RelayState["bb"]["sdk"]["threads"]["send"]>>;
type ChatThread = Pick<Chat, "coordinatorId" | "threadId" | "deskId">;

export type SpawnWork = (id: CoordinatorId, input: Input, pick: ModelPick) => Promise<string>;

const OPENED = "I'll talk with you here from now on. My history, and what I do between your messages, stay in my work thread: open it with Work thread, above the composer.";
const CLOSED = "This chat is closed, so your manager doesn't read what you send here. Open it from Regional Managers to talk to it.";
const NEVER_REACHED = "Your message never reached me, so Continue sent nothing to my work thread. Send it again to pass it on.";
const LOOK_FIRST = "Check my work thread: if your message isn't there or queued, send it again.";
const FORGOTTEN = `I can't tell what this Continue is for any more, so I sent nothing to my work thread. ${LOOK_FIRST}`;
const workUnstarted = (why: string): string => `I couldn't start my work thread to read your message: ${why}. Press Continue to try again, or send it again.`;
const workUnconfirmed = (why: string): string => `I couldn't confirm that my work thread started to read your message: ${why}. Press Continue to check, and start it if it didn't.`;
const continueUnread = (why: string): string => `I couldn't tell what this Continue is for, so I sent nothing to my work thread: ${why}. ${LOOK_FIRST}`;
const WHOLE_LOG = 0;
const NOT_A_CHAT = "This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it.";

export function createForwarding(relay: RelayState, { apply, settle }: Pick<Settling, "apply" | "settle">, spawnWork: SpawnWork) {
  const { bb, store } = relay;

  async function message(deskId: string, threadId: string, input: Input, clientRequestId: string, pick: ModelPick): Promise<void> {
    const accepted: Delta = { kind: "input.accepted", clientRequestId };
    const id = await relay.managerOfChat(threadId);
    if (id === null) return relay.ownTurn(deskId, threadId, [accepted], NOT_A_CHAT);
    await relay.inTurn(id, async () => {
      if (store.chatOf(id)?.threadId !== threadId) return relay.ownTurn(deskId, threadId, [accepted], CLOSED);
      relay.sessionStarted(threadId);
      const chat = store.chat(id);
      if (await isBbNotice(bb, threadId, input, clientRequestId)) return relay.emit(deskId, threadId, chat !== null && relay.isOpen(chat) ? [accepted] : [accepted, { kind: "turn.open" }, { kind: "turn.boundary", status: "completed" }]);
      if (chat === null) return startWork({ coordinatorId: id, threadId, deskId }, accepted, () => startingInput(threadId, input, clientRequestId), pick);
      if (!isPluginOnly(input)) {
        relay.emit(deskId, threadId, [accepted]);
        apply(chat, { kind: "asked" });
        return forward(chat, pick, "message", () => sendAnew(chat, input));
      }
      const retry = await continueOf(bb, threadId, clientRequestId).catch((error: unknown) => continueUnread(messageOf(error)));
      if (typeof retry === "string") return relay.ownTurn(deskId, threadId, [accepted], retry);
      if (retry === null) return relay.ownTurn(deskId, threadId, [accepted], OPENED);
      const declined = declinedContinue(chat);
      if (declined !== null) return relay.ownTurn(deskId, threadId, [accepted], declined);
      relay.emit(deskId, threadId, [accepted]);
      await forward(chat, pick, "continue", () => continued(chat, () => originalOf(bb, threadId, retry)));
    });
  }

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

  async function startingInput(threadId: string, input: Input, clientRequestId: string): Promise<Input> {
    if (!isPluginOnly(input)) return input;
    const retry = await continueOf(bb, threadId, clientRequestId);
    const original = retry === null ? null : await originalOf(bb, threadId, retry);
    if (original === null) throw new Error("bb no longer shows the message this retries, so send it again");
    return original;
  }

  function declinedContinue(chat: Chat): string | null {
    if (relay.stateOf(chat).refused !== null) return NEVER_REACHED;
    return relay.closedFailed(chat.threadId) ? null : FORGOTTEN;
  }

  const boundOf = (chat: Chat): Promise<number> => requestBound(bb, chat.workThreadId);

  const send = (chat: Chat, input: Input): Promise<Sent> => bb.sdk.threads.send({ threadId: chat.workThreadId, input, mode: "queue-if-active" });

  async function sendAnew(chat: Chat, input: Input): Promise<Delivery> {
    ensureReadable(input);
    const after = await boundOf(chat);
    return deliveryOf(await send(chat, input), { kind: "message", after });
  }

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

  async function forward(chat: Chat, pick: ModelPick, what: "message" | "continue", deliver: () => Promise<Delivery>): Promise<void> {
    try {
      await picked(chat, pick);
      apply(chat, { kind: "forwarded", delivery: await deliver() });
    } catch (error) {
      const why = `I couldn't pass that on to my work thread: ${messageOf(error)}`;
      if (relay.isOpen(chat)) relay.emit(chat.deskId, chat.threadId, said(newKey(), why));
      else relay.emit(chat.deskId, chat.threadId, [{ kind: "turn.open" }, ...said(newKey(), why), { kind: "turn.boundary", status: "failed", error: { message: why } }]);
      if (what === "message") apply(chat, { kind: "refused", reason: why });
    }
  }

  async function picked(chat: Chat, { model, reasoningLevel }: ModelPick): Promise<void> {
    if (reasoningLevel !== undefined && !isManagerLevel(reasoningLevel)) throw new Error(`a manager doesn't run on ${reasoningLevel} reasoning. Pick Medium or higher in the chat's picker.`);
    if (model === undefined) return;
    await bb.sdk.threads.update({ threadId: chat.workThreadId, model, ...(reasoningLevel === undefined ? {} : { reasoningLevel }) });
  }

  return { message };
}

function deliveryOf(sent: Sent, row: Extract<Row, { kind: "message" }>): Delivery {
  if (sent.delivery === "queued") return { kind: "queued", id: queuedMessageIdSchema.parse(sent.queuedMessage.id), row };
  if (sent.messageSequence === null) throw new Error("bb recorded no message for it.");
  return { kind: "sent", after: sent.messageSequence - 1 };
}

const noFailedTurnSchema = z.object({ status: z.literal(409), code: z.literal("no_failed_turn") });

const isPluginOnly = (input: Input): boolean => input.every((part) => part.type === "text" && part.visibility === "agent-only");
