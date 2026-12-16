// Where the work thread opens on a reply (front-desk 11): a message the work thread shows, of the work
// turn the reply was written in, or the nearest before it. The user's message that started the turn,
// when it was the user's. A wake's is agent-only, which bb shows nobody, and so is a tool call (bb
// answers "Message not found" for either, seen live), so such a reply is anchored as its turn ends:
// on that turn's last words, or, when it said nothing, the last message shown before them.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { TurnsBb } from "../agents/threads.ts";
import type { Store } from "../store/store.ts";

type EventsList = BbPluginApi["sdk"]["threads"]["events"]["list"];

/** The parts of bb anchoring reads: a work thread's events. */
export type AnchorBb = TurnsBb & {
  sdk: { threads: { events: { list(args: Parameters<EventsList>[0]): Promise<readonly { seq: number; data: unknown }[]> } } };
};

export function replyAnchors(bb: AnchorBb, store: Pick<Store, "unanchoredReplies" | "anchorReply">) {
  /** The seq of the request that started the work turn at `turnSeq`, when the work thread shows it: a message of the user's. why the request: bb 0.52 records a turn's message as its client/turn/requested, right before its turn/started, and no item (seen live). */
  async function shownRequest(workThreadId: string, turnSeq: number): Promise<number | null> {
    const [request] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], beforeSeq: String(turnSeq), order: "desc", limit: "1" });
    return request !== undefined && isShown(request.data) ? request.seq : null;
  }

  /**
   * The seq of the last message the work thread shows by the end of the work turn at `turnSeq`: an
   * agent message with words, or a request of the user's; null while the turn runs, or when none of
   * the last page of each before its end is one.
   */
  async function lastShown(workThreadId: string, turnSeq: number): Promise<number | null> {
    const [end] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["turn/completed"], afterSeq: String(turnSeq), order: "asc", limit: "1" });
    if (end === undefined) return null;
    const before = { threadId: workThreadId, beforeSeq: String(end.seq), order: "desc", limit: "100" } as const;
    const [items, requests] = await Promise.all([bb.sdk.threads.events.list({ ...before, types: ["item/completed"] }), bb.sdk.threads.events.list({ ...before, types: ["client/turn/requested"] })]);
    const shown = [items.find(({ data }) => hasWords(data))?.seq, requests.find(({ data }) => isShown(data))?.seq].filter((seq) => seq !== undefined);
    return shown.length === 0 ? null : Math.max(...shown);
  }

  return {
    /** Where a reply written in the work turn at `turnSeq` is anchored as it is posted: the user's message that started the turn; null for a wake's. */
    atReply: shownRequest,

    /**
     * A turn of the work thread ended: each of its replies still unanchored whose turn has ended is
     * anchored on the last message shown by then. why every one, not the latest turn's: one whose
     * anchoring failed (bb's events unread) is tried again at the next turn's end.
     */
    async atTurnEnd(workThreadId: string): Promise<void> {
      for (const { id, workTurnSeq } of store.unanchoredReplies(workThreadId)) {
        const seq = await lastShown(workThreadId, workTurnSeq);
        if (seq !== null) store.anchorReply(id, seq);
      }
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
