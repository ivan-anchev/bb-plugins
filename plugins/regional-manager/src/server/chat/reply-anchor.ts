// Where the work thread opens on a reply (front-desk 11): a message of the work turn the reply was
// written in that the work thread shows. The user's message that started the turn, when it was the
// user's; a wake's is agent-only, which bb shows nobody, so such a reply is anchored as its turn ends,
// on that turn's last words. A turn that ended with none leaves its reply unanchored.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { latestTurnSeq, type TurnsBb } from "../agents/threads.ts";
import type { Store } from "../store/store.ts";

type EventsList = BbPluginApi["sdk"]["threads"]["events"]["list"];

/** The parts of bb anchoring reads: a work thread's events. */
export type AnchorBb = TurnsBb & {
  sdk: { threads: { events: { list(args: Parameters<EventsList>[0]): Promise<readonly { seq: number; data: unknown }[]> } } };
};

export function replyAnchors(bb: AnchorBb, store: Pick<Store, "unanchoredReply" | "anchorReply">) {
  /** The seq of the request that started the work turn at `turnSeq`, when the work thread shows it: a message of the user's. why the request: bb 0.52 records a turn's message as its client/turn/requested, right before its turn/started, and no item (seen live). */
  async function shownRequest(workThreadId: string, turnSeq: number): Promise<number | null> {
    const [request] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], beforeSeq: String(turnSeq), order: "desc", limit: "1" });
    return request !== undefined && isShown(request.data) ? request.seq : null;
  }

  /** The seq of the last message with words in the work turn at `turnSeq`, once it ended; null while it runs, or when it said nothing. */
  async function lastWords(workThreadId: string, turnSeq: number): Promise<number | null> {
    const [end] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["turn/completed"], afterSeq: String(turnSeq), order: "asc", limit: "1" });
    if (end === undefined) return null;
    const items = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["item/completed"], afterSeq: String(turnSeq), beforeSeq: String(end.seq), order: "desc", limit: "100" });
    return items.find(({ data }) => hasWords(data))?.seq ?? null;
  }

  return {
    /** Where a reply written in the work turn at `turnSeq` is anchored as it is posted: the user's message that started the turn; null for a wake's. */
    atReply: shownRequest,

    /** The work thread's latest turn ended: its reply, still unanchored, is anchored on that turn's last words. */
    async atTurnEnd(workThreadId: string): Promise<void> {
      const turnSeq = await latestTurnSeq(bb, workThreadId);
      const replyId = turnSeq === null ? null : store.unanchoredReply(workThreadId, turnSeq);
      if (turnSeq === null || replyId === null) return;
      const seq = await lastWords(workThreadId, turnSeq);
      if (seq !== null) store.anchorReply(replyId, seq);
    },
  };
}

/** Whether a turn's request shows in its thread: any part of it not the plugin's agent-only text. */
const isShown = (data: unknown): boolean => {
  const request = requestSchema.safeParse(data);
  return request.success && request.data.input.some((part) => part.type !== "text" || part.visibility !== "agent-only");
};
const requestSchema = z.object({ input: z.array(z.object({ type: z.string(), visibility: z.string().optional() })) });

/** Whether an item is a message of the agent's with words in it. */
const hasWords = (data: unknown): boolean => agentMessageSchema.safeParse(data).success;
const agentMessageSchema = z.object({ item: z.object({ type: z.literal("agentMessage"), text: z.string().trim().min(1) }) });
