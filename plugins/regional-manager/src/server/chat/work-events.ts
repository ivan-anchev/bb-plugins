// What the chat reads of its work thread in bb: its status and queue, and in its events the turn
// that read the user's latest message, whether it ended and its last words, the latest request
// and bb's reason for a failure (reply-anchor.ts reads which requests and messages it shows); in
// the chat, the message a Continue re-submits.
//
// why the turn's events, not the idle's payload: a thread.idle reaches the plugin after the change
// it announces, so by the time the relay holds the chat, another turn may run (measured on bb 0.52,
// BBP-265: 37 of 37 Claude Code and 9 of 9 scripted messages sent as a wake ended found the work
// thread already active, with the message's request recorded, when the send answered "sent", while
// the wake's idle reached the plugin about 15 ms before that answer). So bb's status says whether
// anything runs, and while something does, only the turn holding the forwarded request decides.
// Re-measure the order of thread.idle, message.dispatched and send's answer, and when send
// records the request, when bb changes.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { queuedMessageIdSchema, type ChatState, type WorkNow, type WorkThread } from "../../model/chat/chat-turn.ts";
import { promptInputsSchema } from "../../model/chat/prompt-input.ts";
import type { TurnsBb } from "../agents/threads.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type EventsList = Threads["events"]["list"];

/** The parts of bb that reading a work thread's events uses, and the plugin's own id, which marks the messages the relay forwarded. */
export type WorkEventsBb = TurnsBb & {
  pluginId: string;
  sdk: { threads: { events: { list(args: Parameters<EventsList>[0]): Promise<readonly { seq: number; data: unknown }[]> } } };
};

/** The parts of bb that reading the work thread now uses: its events, its status and its queue. */
export type WorkBb = WorkEventsBb & {
  sdk: {
    threads: {
      get(args: { threadId: string }): Promise<{ status: Awaited<ReturnType<Threads["get"]>>["status"] }>;
      queuedMessages: { list(args: { threadId: string }): Promise<readonly { id: string; state: string; failureReason: string | null }[]> };
    };
  };
};

/** How far back a read looks: bb's largest page. */
const PAGE = 100;

/** A failure's reason when bb gives none. */
const NO_REASON = "My work turn failed.";
/** Why a queued message was lost when bb gave up on it with no reason. */
const GAVE_UP = "bb gave up sending it.";

/**
 * The work thread now, for the chat in `state`: which of its queued messages still wait and which
 * bb gave up sending, and the thread. `announced`: the reason bb gave as it announced a failure,
 * which is the one it shows (getLastThreadErrorMessage, bb 0.52).
 */
export async function readWork(bb: WorkBb, workThreadId: string, state: ChatState, announced: string | null): Promise<WorkNow> {
  const [{ status }, queue] = await Promise.all([bb.sdk.threads.get({ threadId: workThreadId }), state.queued.size === 0 ? [] : bb.sdk.threads.queuedMessages.list({ threadId: workThreadId })]);
  const ours = queue.flatMap(({ id, state: rowState, failureReason }) => {
    const queued = queuedMessageIdSchema.parse(id);
    return state.queued.has(queued) ? [{ id: queued, gaveUp: rowState === "failed_exhausted", reason: failureReason ?? GAVE_UP }] : [];
  });
  return {
    left: new Set(ours.filter(({ gaveUp }) => !gaveUp).map(({ id }) => id)),
    gaveUp: ours.filter(({ gaveUp }) => gaveUp).map(({ id, reason }) => ({ id, reason })),
    thread: await threadNow(bb, workThreadId, status, { engaged: state.turn !== null || state.queued.size > 0, announced }),
  };
}

async function threadNow(bb: WorkEventsBb, workThreadId: string, status: Awaited<ReturnType<WorkBb["sdk"]["threads"]["get"]>>["status"], { engaged, announced }: { engaged: boolean; announced: string | null }): Promise<WorkThread> {
  switch (status) {
    case "idle":
    case "pending":
      return { kind: "idle" };
    case "error": {
      const { latest } = await requestsOf(bb, workThreadId);
      return { kind: "failed", request: latest?.requestId ?? null, ofRead: latest?.ours === true, reason: announced ?? (await reasonAfter(bb, workThreadId, latest?.seq ?? 0)) };
    }
    case "active":
    case "starting":
    case "stopping":
      return { kind: "running", readEnded: engaged && (await readHasEnded(bb, workThreadId)) };
    default:
      // why running, unended: a status newer than this SDK changes nothing in the chat.
      status satisfies never;
      return { kind: "running", readEnded: false };
  }
}

/** Whether the work turn holding the user's latest message has ended; false while none is recorded. */
export async function readHasEnded(bb: WorkEventsBb, workThreadId: string): Promise<boolean> {
  const { forwarded } = await requestsOf(bb, workThreadId);
  return forwarded !== undefined && (await endAfter(bb, workThreadId, forwarded.seq)) !== null;
}

/**
 * The words of the last message of the work turn that read the user's latest message, as written;
 * null: none. why page back to the request: a turn of many tool calls can end long after its last
 * words.
 */
export async function lastWords(bb: WorkEventsBb, workThreadId: string): Promise<string | null> {
  const { forwarded } = await requestsOf(bb, workThreadId);
  if (forwarded === undefined) return null;
  const end = await endAfter(bb, workThreadId, forwarded.seq);
  for (let before = end; ; ) {
    const items = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["item/completed"], afterSeq: String(forwarded.seq), ...(before === null ? {} : { beforeSeq: String(before) }), order: "desc", limit: String(PAGE) });
    const words = items.map(({ data }) => wordsOf(data)).find((each) => each !== null);
    const oldest = items.at(-1);
    if (words !== undefined) return words;
    if (items.length < PAGE || oldest === undefined) return null;
    before = oldest.seq;
  }
}

/**
 * The message the chat's request `clientRequestId` re-submits, when it is bb's Continue of an
 * earlier request: that request's parts, null when it is past the page read or unreadable; and no
 * retry at all (null) for any other request.
 */
export async function retriedMessage(bb: WorkEventsBb, chatThreadId: string, clientRequestId: string): Promise<{ original: z.infer<typeof promptInputsSchema> | null } | null> {
  const requests = parsedRequests(await bb.sdk.threads.events.list({ threadId: chatThreadId, types: ["client/turn/requested"], order: "desc", limit: String(PAGE) }));
  const retryOf = requests.find(({ requestId }) => requestId === clientRequestId)?.retryOfRequestId;
  if (retryOf === undefined) return null;
  const original = promptInputsSchema.safeParse(requests.find(({ requestId }) => requestId === retryOf)?.input);
  return { original: original.success ? original.data : null };
}

/**
 * The work thread's latest request, and whether it carries the user's message (`ours`: one the
 * relay forwarded, or bb's retry of one); and the latest that does.
 */
async function requestsOf(bb: WorkEventsBb, workThreadId: string) {
  const requests = parsedRequests(await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], order: "desc", limit: String(PAGE) }));
  const forwarded = new Set(requests.filter((request) => request.originPluginId === bb.pluginId && shows(request)).map(({ requestId }) => requestId));
  const isOurs = ({ requestId, retryOfRequestId }: Request): boolean => forwarded.has(requestId) || (retryOfRequestId !== undefined && forwarded.has(retryOfRequestId));
  const [latest] = requests;
  return { latest: latest === undefined ? undefined : { ...latest, ours: isOurs(latest) }, forwarded: requests.find(isOurs) };
}

/** The seq of the first turn end after `seq`: a turn's `turn/completed`, or a request bb refused at the door; null: none yet. */
async function endAfter(bb: WorkEventsBb, workThreadId: string, seq: number): Promise<number | null> {
  const after = { threadId: workThreadId, afterSeq: String(seq), order: "asc", limit: "1" } as const;
  const ends = await Promise.all([bb.sdk.threads.events.list({ ...after, types: ["turn/completed"] }), bb.sdk.threads.events.list({ ...after, types: ["client/turn/rejected"] })]);
  const seqs = ends.flatMap(([first]) => (first === undefined ? [] : [first.seq]));
  return seqs.length === 0 ? null : Math.min(...seqs);
}

/**
 * bb's reason for the failure after the request at `seq`, as bb words it: its latest error event
 * (getLastThreadErrorMessage, bb 0.52), else the failed turn's own error, else a generic line.
 */
async function reasonAfter(bb: WorkEventsBb, workThreadId: string, seq: number): Promise<string> {
  const after = { threadId: workThreadId, afterSeq: String(seq), order: "desc", limit: "1" } as const;
  const [[error], [end]] = await Promise.all([bb.sdk.threads.events.list({ ...after, types: ["system/error", "provider/error"] }), bb.sdk.threads.events.list({ ...after, types: ["turn/completed"] })]);
  return errorTextOf(error?.data) ?? completionSchema.safeParse(end?.data).data?.error?.message ?? NO_REASON;
}

/** A system/error's message, or a provider/error's detail (else message) with the facts bb adds. */
function errorTextOf(data: unknown): string | null {
  const error = errorSchema.safeParse(data);
  if (!error.success) return null;
  const { message, detail, errorInfo } = error.data;
  const text = detail ?? message;
  if (errorInfo === undefined) return text;
  const facts = [errorInfo.category, errorInfo.httpStatusCode === null ? null : `HTTP ${errorInfo.httpStatusCode}`, errorInfo.providerCode].filter((fact) => fact !== null);
  return `${text} (${facts.join(", ")})`;
}
const errorSchema = z.object({
  message: z.string(),
  detail: z.string().optional(),
  errorInfo: z.object({ category: z.string(), httpStatusCode: z.number().nullable(), providerCode: z.string().nullable() }).optional(),
});
const completionSchema = z.object({ error: z.object({ message: z.string() }).optional() });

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
