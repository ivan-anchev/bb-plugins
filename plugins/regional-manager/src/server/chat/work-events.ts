// What the chat reads in bb's events: in the work thread, the turn that read the user's latest
// message, whether and how it ended, with its last words, and which requests and messages it shows
// (reply-anchor.ts); in the chat, the message a Retry re-submits. why events, not bb's status or the idle's payload: a
// thread.idle reaches the plugin after the change it announces, so by the time the relay holds the
// chat, another turn may run (measured on bb 0.52, BBP-265: 37 of 37 Claude Code and 9 of 9
// scripted messages sent as a wake ended found the work thread already active, with the message's
// request recorded, when the send answered "sent", while the wake's idle reached the plugin about 15
// ms before that answer). Only the turn holding the forwarded request decides. Re-measure the order
// of thread.idle, message.dispatched and send's answer, and when send records the request, when bb changes.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { WorkEnd } from "../../model/chat/chat-turn.ts";
import { promptInputsSchema } from "../../model/chat/prompt-input.ts";
import type { TurnsBb } from "../agents/threads.ts";

type EventsList = BbPluginApi["sdk"]["threads"]["events"]["list"];

/** The parts of bb that reading a work thread uses: its events, and the plugin's own id, which marks the messages the relay forwarded. */
export type WorkEventsBb = TurnsBb & {
  pluginId: string;
  sdk: { threads: { events: { list(args: Parameters<EventsList>[0]): Promise<readonly { seq: number; data: unknown }[]> } } };
};

/** The work turn that read the user's latest message: still running (or not recorded yet), or ended, how, and with its last words (null: none). */
type ReadTurn = { kind: "running" } | { kind: "ended"; how: WorkEnd; lastWords: string | null };

/** How far back a read looks: bb's largest page. */
const PAGE = 100;

/** What a turn's end says when bb gave no reason. */
const NO_REASON = "My work turn failed.";

/**
 * The work turn that read the latest message the relay forwarded, as the work thread's events show
 * it: its request, the first turn end after it (`turn/completed`, or a refusal at the door), and the
 * last message with words between them. why "running" with no forwarded request found: nothing is
 * proven ended; the tick's backstop closes a chat turn bb reads settled.
 */
export async function readTurn(bb: WorkEventsBb, workThreadId: string): Promise<ReadTurn> {
  const [request] = await forwardedRequests(bb, workThreadId);
  if (request === undefined) return { kind: "running" };
  const end = await endAfter(bb, workThreadId, request.seq);
  return end === null ? { kind: "running" } : { kind: "ended", how: end.how, lastWords: await lastWords(bb, workThreadId, request.seq, end.seq) };
}

/**
 * The work thread's failed turn that read the user's message, by its request's id, while it is
 * still the work thread's latest: bb's Retry of it continues that message. null: none, or a later
 * request (a wake's) has superseded it.
 */
export async function failedRead(bb: WorkEventsBb, workThreadId: string): Promise<string | null> {
  const [request] = await forwardedRequests(bb, workThreadId);
  if (request === undefined || !request.latest) return null;
  const end = await endAfter(bb, workThreadId, request.seq);
  return end?.how.kind === "failed" ? request.requestId : null;
}

/**
 * The message the chat's request `clientRequestId` re-submits, when it is bb's Retry (Continue) of
 * an earlier request: that request's parts, null when it is past the page read or unreadable; and
 * no retry at all (null) for any other request.
 */
export async function retriedMessage(bb: WorkEventsBb, chatThreadId: string, clientRequestId: string): Promise<{ original: z.infer<typeof promptInputsSchema> | null } | null> {
  const requests = parsedRequests(await bb.sdk.threads.events.list({ threadId: chatThreadId, types: ["client/turn/requested"], order: "desc", limit: String(PAGE) }));
  const retryOf = requests.find(({ requestId }) => requestId === clientRequestId)?.retryOfRequestId;
  if (retryOf === undefined) return null;
  const original = promptInputsSchema.safeParse(requests.find(({ requestId }) => requestId === retryOf)?.input);
  return { original: original.success ? original.data : null };
}

/**
 * The work thread's requests that carry the user's message, newest first: one the relay forwarded,
 * or bb's retry of one; `latest`, it is the work thread's newest request of all.
 */
async function forwardedRequests(bb: WorkEventsBb, workThreadId: string): Promise<{ seq: number; requestId: string; latest: boolean }[]> {
  const requests = parsedRequests(await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], order: "desc", limit: String(PAGE) }));
  const forwarded = new Set(requests.filter((request) => request.originPluginId === bb.pluginId && shows(request)).map(({ requestId }) => requestId));
  return requests.flatMap(({ seq, requestId, retryOfRequestId }, at) =>
    forwarded.has(requestId) || (retryOfRequestId !== undefined && forwarded.has(retryOfRequestId)) ? [{ seq, requestId, latest: at === 0 }] : [],
  );
}

/** The first turn end after `seq`, and how it ended: a turn's `turn/completed`, or a request bb refused at the door; null: none yet. */
async function endAfter(bb: WorkEventsBb, workThreadId: string, seq: number): Promise<{ seq: number; how: WorkEnd } | null> {
  const after = { threadId: workThreadId, afterSeq: String(seq), order: "asc", limit: "1" } as const;
  const [[completed], [refused]] = await Promise.all([bb.sdk.threads.events.list({ ...after, types: ["turn/completed"] }), bb.sdk.threads.events.list({ ...after, types: ["client/turn/rejected"] })]);
  const ends = [
    ...(completed === undefined ? [] : [{ seq: completed.seq, how: completionOf(completed.data) }]),
    ...(refused === undefined ? [] : [{ seq: refused.seq, how: { kind: "failed" as const, message: refusalSchema.safeParse(refused.data).data?.message ?? NO_REASON } }]),
  ];
  return ends.sort((a, b) => a.seq - b.seq)[0] ?? null;
}

/** How a `turn/completed` says its turn ended: failed, with bb's reason, or not (completed or interrupted). */
const completionOf = (data: unknown): WorkEnd => {
  const completion = completionSchema.safeParse(data);
  return completion.success && completion.data.status === "failed" ? { kind: "failed", message: completion.data.error?.message ?? NO_REASON } : { kind: "completed" };
};
const completionSchema = z.object({ status: z.string(), error: z.object({ message: z.string() }).optional() });
const refusalSchema = z.object({ message: z.string() });

/**
 * The words of the work turn's own last message with any between `fromSeq` and `toSeq`, as written;
 * null: none. why page back to the request: a turn of many tool calls can end long after its last words.
 */
async function lastWords(bb: WorkEventsBb, workThreadId: string, fromSeq: number, toSeq: number): Promise<string | null> {
  for (let before = toSeq; ; ) {
    const items = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["item/completed"], afterSeq: String(fromSeq), beforeSeq: String(before), order: "desc", limit: String(PAGE) });
    const words = items.map(({ data }) => wordsOf(data)).find((each) => each !== null);
    const oldest = items.at(-1);
    if (words !== undefined) return words;
    if (items.length < PAGE || oldest === undefined) return null;
    before = oldest.seq;
  }
}

/** Whether a turn's request shows in its thread: any part of it not the plugin's agent-only text. */
export const isShown = (data: unknown): boolean => {
  const request = requestSchema.safeParse(data);
  return request.success && shows(request.data);
};

/** The requests among `events` that parse, each with its seq, in their order. */
const parsedRequests = (events: readonly { seq: number; data: unknown }[]) =>
  events.flatMap(({ seq, data }) => {
    const request = requestSchema.safeParse(data);
    return request.success ? [{ seq, ...request.data }] : [];
  });

type Request = z.infer<typeof requestSchema>;
/**
 * A turn's request, down to what the chat reads: its id, the request a retry re-submits, the
 * plugin that sent it (a message the relay forwarded is the plugin's and shown; a wake is never
 * shown), and its parts, each kept whole for a retry to send again.
 */
const requestSchema = z.object({
  requestId: z.string(),
  retryOfRequestId: z.string().optional(),
  originPluginId: z.string().optional(),
  input: z.array(z.looseObject({ type: z.string(), visibility: z.string().optional() })),
});
const shows = (request: Request): boolean => request.input.some((part) => part.type !== "text" || part.visibility !== "agent-only");

/**
 * The words of an item that is the turn's own message (not a nested agent's, under a tool call)
 * with any, as written; null for any other item. why as written: a message's leading spaces are
 * Markdown, as an indented code block's.
 */
export const wordsOf = (data: unknown): string | null => {
  const message = agentMessageSchema.safeParse(data);
  return message.success && message.data.parentToolCallId === undefined ? message.data.item.text : null;
};
const agentMessageSchema = z.object({ parentToolCallId: z.string().optional(), item: z.object({ type: z.literal("agentMessage"), text: z.string().refine((text) => text.trim() !== "") }) });
