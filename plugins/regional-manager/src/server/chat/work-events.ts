// What a manager's work thread shows in its events, as the chat reads them: the turn that read the
// user's latest message, and whether it ended, with its last words; and which requests and messages
// the work thread shows (reply-anchor.ts). why events, not bb's status or the idle's payload: a
// thread.idle reaches the plugin after the change it announces, so by the time the relay holds the
// chat, another turn may run (measured on bb 0.52, BBP-265: 37 of 37 Claude Code and 9 of 9
// scripted messages sent as a wake ended found the work thread already active, with the message's
// request recorded, when the send answered "sent", while the wake's idle reached the plugin about 15
// ms before that answer). Only the turn holding the forwarded request decides. Re-measure the order
// of thread.idle, message.dispatched and send's answer, and when send records the request, when bb changes.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { TurnsBb } from "../agents/threads.ts";

type EventsList = BbPluginApi["sdk"]["threads"]["events"]["list"];

/** The parts of bb that reading a work thread uses: its events, and the plugin's own id, which marks the messages the relay forwarded. */
export type WorkEventsBb = TurnsBb & {
  pluginId: string;
  sdk: { threads: { events: { list(args: Parameters<EventsList>[0]): Promise<readonly { seq: number; data: unknown }[]> } } };
};

/** The work turn that read the user's latest message: still running (or not recorded yet), or ended, with its last words (null: none). */
export type ReadTurn = { kind: "running" } | { kind: "ended"; lastWords: string | null };

/** How far back a read looks: bb's largest page. */
const PAGE = "100";

/**
 * The work turn that read the latest message the relay forwarded, as the work thread's events show
 * it: its request, the first turn end after it (`turn/completed`, or a refusal at the door), and the
 * last message with words between them. why "running" with no forwarded request found: nothing is
 * proven ended; the tick's backstop closes a chat turn bb reads settled.
 */
export async function readTurn(bb: WorkEventsBb, workThreadId: string): Promise<ReadTurn> {
  const request = await lastForwarded(bb, workThreadId);
  if (request === undefined) return { kind: "running" };
  const end = await endAfter(bb, workThreadId, request.seq);
  return end === null ? { kind: "running" } : { kind: "ended", lastWords: await lastWords(bb, workThreadId, request.seq, end) };
}

/** The latest request in the work thread that carries the user's message: one the relay forwarded, or bb's retry of one. */
async function lastForwarded(bb: WorkEventsBb, workThreadId: string): Promise<{ seq: number } | undefined> {
  const requests = (await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], order: "desc", limit: PAGE })).flatMap(({ seq, data }) => {
    const request = requestSchema.safeParse(data);
    return request.success ? [{ seq, ...request.data }] : [];
  });
  const forwarded = new Set(requests.filter((request) => request.originPluginId === bb.pluginId && shows(request)).map(({ requestId }) => requestId));
  return requests.find(({ requestId, retryOfRequestId }) => forwarded.has(requestId) || (retryOfRequestId !== undefined && forwarded.has(retryOfRequestId)));
}

/** The seq of the first turn end after `seq`: a turn's `turn/completed`, or a request bb refused at the door; null: none yet. */
async function endAfter(bb: WorkEventsBb, workThreadId: string, seq: number): Promise<number | null> {
  const after = { threadId: workThreadId, afterSeq: String(seq), order: "asc", limit: "1" } as const;
  const [[completed], [refused]] = await Promise.all([bb.sdk.threads.events.list({ ...after, types: ["turn/completed"] }), bb.sdk.threads.events.list({ ...after, types: ["client/turn/rejected"] })]);
  const ends = [completed?.seq, refused?.seq].filter((each) => each !== undefined);
  return ends.length === 0 ? null : Math.min(...ends);
}

/** The words of the last agent message with any between `fromSeq` and `toSeq`; null: none. */
async function lastWords(bb: WorkEventsBb, workThreadId: string, fromSeq: number, toSeq: number): Promise<string | null> {
  const items = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["item/completed"], afterSeq: String(fromSeq), beforeSeq: String(toSeq), order: "desc", limit: PAGE });
  return items.map(({ data }) => wordsOf(data)).find((words) => words !== null) ?? null;
}

/** Whether a turn's request shows in its thread: any part of it not the plugin's agent-only text. */
export const isShown = (data: unknown): boolean => {
  const request = requestSchema.safeParse(data);
  return request.success && shows(request.data);
};

/** The request a retry re-submits, when `data` is the request `requestId` and bb's retry of another; null for any other. */
export const retryOf = (data: unknown, requestId: string): string | null => {
  const request = requestSchema.safeParse(data);
  return request.success && request.data.requestId === requestId ? (request.data.retryOfRequestId ?? null) : null;
};

type Request = z.infer<typeof requestSchema>;
/**
 * A turn's request, down to what the chat reads: its id, the request a retry re-submits, the
 * plugin that sent it (a message the relay forwarded is the plugin's and shown; a wake is never
 * shown), and its parts.
 */
const requestSchema = z.object({
  requestId: z.string(),
  retryOfRequestId: z.string().optional(),
  originPluginId: z.string().optional(),
  input: z.array(z.object({ type: z.string(), visibility: z.string().optional() })),
});
const shows = (request: Request): boolean => request.input.some((part) => part.type !== "text" || part.visibility !== "agent-only");

/** The words of an item that is a message of the agent's with any; null for any other item. */
export const wordsOf = (data: unknown): string | null => {
  const message = agentMessageSchema.safeParse(data);
  return message.success ? message.data.item.text : null;
};
const agentMessageSchema = z.object({ item: z.object({ type: z.literal("agentMessage"), text: z.string().trim().min(1) }) });
