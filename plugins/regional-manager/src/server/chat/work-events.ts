// What the chat reads of its work thread in bb: the queue rows bb gave up sending; the user's
// requests after the chat's floor, and how each one's work turn ended and its last words; the
// latest request and bb's reason for a failure; the request a work turn read; in the chat, the
// request a Continue re-submits, and its message, and the chat's last message.
//
// why forward from the floor, in small pages: a request is read only when it may be the user's
// and unaccounted, so a long-lived manager's log costs no more than a fresh one, and no answer
// nears bb's 8 MiB cap (THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT, bb 0.52); the relay passes on no
// message bb couldn't read back alone (ensureReadable). why requests are told by
// their origin, not by being latest: the request the chat waits on may not be recorded yet, or a
// later one may already be (bb records a queued message's request only as it sends it).
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { queuedMessageIdSchema, type ChatState, type Fallback, type TurnEnd, type WorkNow, type WorkThread } from "../../model/chat/chat-turn.ts";
import { promptInputsSchema, type PromptInputs } from "../../model/chat/prompt-input.ts";
import { latestTurnSeq, type TurnsBb } from "../agents/threads.ts";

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

/** How many events one read of the work thread asks for. */
const PAGE = 10;
/** bb's cap on the event data one read answers (THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT, bb 0.52). */
const READ_CAP = 8 * 1024 * 1024;
/** Room under the cap for what bb records around a message in its request (ids, origin, target, model): well under a kilobyte (bb 0.52). */
const REQUEST_FIELDS = 64 * 1024;

/** A failure's reason when bb gives none. */
const NO_REASON = "My work turn failed.";
/** Why a queued message was lost when bb gave up on it with no reason. */
const GAVE_UP = "bb gave up sending it.";

/**
 * The work thread now, for the chat in `state`. `announced`: the reason bb gave as it announced a
 * failure, which is the one it shows (getLastThreadErrorMessage, bb 0.52).
 */
export async function readWork(bb: WorkBb, workThreadId: string, state: ChatState, announced: string | null): Promise<WorkNow> {
  const [{ status }, gaveUp, requests] = await Promise.all([bb.sdk.threads.get({ threadId: workThreadId }), gaveUpOf(bb, workThreadId, state), usersRequests(bb, workThreadId, state)]);
  return { gaveUp, requests, thread: await threadNow(bb, workThreadId, status, state, announced) };
}

/** The rows the chat waits on that bb gave up sending, with bb's reason; no read while it waits on none. */
async function gaveUpOf(bb: WorkBb, workThreadId: string, state: ChatState): Promise<WorkNow["gaveUp"]> {
  if (state.queued.size === 0) return [];
  const queue = await bb.sdk.threads.queuedMessages.list({ threadId: workThreadId });
  return queue.flatMap(({ id, state: rowState, failureReason }) => {
    const queued = queuedMessageIdSchema.parse(id);
    return state.queued.has(queued) && rowState === "failed_exhausted" ? [{ id: queued, reason: failureReason ?? GAVE_UP }] : [];
  });
}

/**
 * The user's requests after the chat's floor, oldest first, each with how its work turn ended, up
 * to the first that hasn't; none while the floor is null.
 */
async function usersRequests(bb: WorkEventsBb, workThreadId: string, { floor, retried }: ChatState): Promise<WorkNow["requests"]> {
  if (floor === null) return [];
  const read: { seq: number; end: TurnEnd | null }[] = [];
  for (let after = floor; ; ) {
    const page = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], afterSeq: String(after), order: "asc", limit: String(PAGE) });
    for (const { seq } of parsedRequests(page).filter((request) => isUsers(bb, request, retried))) {
      const end = await endAfter(bb, workThreadId, seq);
      read.push({ seq, end });
      if (end === null) return read;
    }
    const last = page.at(-1);
    if (page.length < PAGE || last === undefined) return read;
    after = last.seq;
  }
}

/**
 * Refuses the user's message `input` when bb couldn't read it back as a request of its own. why: the
 * chat follows the work thread by reading the requests there, and one past bb's cap fails every such
 * read, holding the chat's turn and its news for good.
 */
export function ensureReadable(input: PromptInputs): void {
  const bytes = new TextEncoder().encode(JSON.stringify(input)).length;
  if (bytes > READ_CAP - REQUEST_FIELDS) throw new Error(`your message is ${(bytes / 1024 / 1024).toFixed(1)} MiB, and bb reads one back only under 8 MiB. Send it in parts, or attach it as a file.`);
}

/** Whether a request of the user's after the chat's floor is unended: the running work turn reads their message. */
export async function readsUsersMessage(bb: WorkEventsBb, workThreadId: string, state: ChatState): Promise<boolean> {
  return (await usersRequests(bb, workThreadId, state)).some(({ end }) => end === null);
}

async function threadNow(bb: WorkEventsBb, workThreadId: string, status: Awaited<ReturnType<WorkBb["sdk"]["threads"]["get"]>>["status"], state: ChatState, announced: string | null): Promise<WorkThread> {
  switch (status) {
    case "idle":
    case "pending":
      return { kind: "idle" };
    case "error": {
      // why no request read with no turn of the chat's open or blocked: the failure only adds its row, and the request, the user's whole message, may alone pass bb's cap.
      // why bb's reason from the latest turn's start on: an earlier turn's error must never stand for this one's.
      if (!state.open && state.blockedBy === null) return { kind: "failed", request: null, reason: announced ?? (await reasonAfter(bb, workThreadId, (await latestTurnSeq(bb, workThreadId)) ?? 0)) };
      const [latest] = parsedRequests(await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], order: "desc", limit: "1" }));
      const request = latest === undefined ? null : { id: latest.requestId, ofRead: isUsers(bb, latest, state.retried) };
      return { kind: "failed", request, reason: announced ?? (await reasonAfter(bb, workThreadId, latest?.seq ?? 0)) };
    }
    case "active":
    case "starting":
    case "stopping":
      return { kind: "running" };
    default:
      // why running: a status newer than this SDK changes nothing in the chat.
      status satisfies never;
      return { kind: "running" };
  }
}

/**
 * A seq of the work thread every request bb records from now on comes after, and every request an
 * earlier chat turn accounted for comes before: its latest turn start, turn end or refusal; 0:
 * none. why these, not its latest request: they are small, where a request carries the user's
 * whole message, which may alone pass bb's cap; and a request comes before its turn's start, or,
 * steered into a running turn, before that turn's end, which a chat turn waits for to account for it.
 */
export async function requestBound(bb: WorkEventsBb, workThreadId: string): Promise<number> {
  const [latest] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["turn/started", "turn/completed", "client/turn/rejected"], order: "desc", limit: "1" });
  return latest?.seq ?? 0;
}

/**
 * The requests the running work turn at `turnSeq` has read: `started`, the one recorded right
 * before it started, with whether the work thread shows it (a message of the user's), null: none;
 * `steered`, any bb steered into it since, oldest first, as it does with a queued message sent now
 * while the turn runs; and `readsUsers`, whether any of them carries the user's message (`retried`:
 * the requests whose failure closed a chat turn, whose retries carry it too). why every one after
 * its start: while it runs, bb records a request only as it joins this turn.
 */
export async function requestsOfTurn(
  bb: WorkEventsBb,
  workThreadId: string,
  turnSeq: number,
  retried: ReadonlySet<string>,
): Promise<{ started: { seq: number; shown: boolean } | null; steered: readonly number[]; readsUsers: boolean }> {
  const [before] = parsedRequests(await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], beforeSeq: String(turnSeq), order: "desc", limit: "1" }));
  const steered: ReturnType<typeof parsedRequests> = [];
  for (let after = turnSeq; ; ) {
    const page = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["client/turn/requested"], afterSeq: String(after), order: "asc", limit: String(PAGE) });
    steered.push(...parsedRequests(page));
    const last = page.at(-1);
    if (page.length < PAGE || last === undefined) break;
    after = last.seq;
  }
  return {
    started: before === undefined ? null : { seq: before.seq, shown: shows(before) },
    steered: steered.map(({ seq }) => seq),
    readsUsers: [...(before === undefined ? [] : [before]), ...steered].some((request) => isUsers(bb, request, retried)),
  };
}

/**
 * The last message of the work turn that read the fallback's request, before that turn's end: its
 * words, as written, and its seq; null: none. why page back from its end: a turn of many tool calls
 * can end long after its last words.
 */
export async function lastWords(bb: WorkEventsBb, workThreadId: string, { request, end }: Fallback): Promise<{ text: string; seq: number } | null> {
  for (let before = end; ; ) {
    const items = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["item/completed"], afterSeq: String(request), beforeSeq: String(before), order: "desc", limit: String(PAGE) });
    const words = items.flatMap(({ seq, data }) => {
      const text = wordsOf(data);
      return text === null ? [] : [{ text, seq }];
    })[0];
    const oldest = items.at(-1);
    if (words !== undefined) return words;
    if (items.length < PAGE || oldest === undefined) return null;
    before = oldest.seq;
  }
}

/**
 * Whether the chat holds a request bb hasn't settled yet: a message of the user's on its way to the
 * relay. bb settles a request as the desk accepts it (turn/input/accepted) or as bb refuses it at the
 * door (client/turn/rejected), and holds it unsettled until then (bb 0.52). why read from bb: bb
 * marks the chat read, and says so, as the user sends, before it hands the desk their message
 * (BBP-262). why a request after the latest settling, not the latest request: a request carries the
 * user's whole message, which may alone pass bb's 8 MiB cap, so one is read only while on its way.
 */
export async function messageArriving(bb: WorkEventsBb, chatThreadId: string): Promise<boolean> {
  const [settled] = await bb.sdk.threads.events.list({ threadId: chatThreadId, types: ["turn/input/accepted", "client/turn/rejected"], order: "desc", limit: "1" });
  const [arriving] = await bb.sdk.threads.events.list({ threadId: chatThreadId, types: ["client/turn/requested"], afterSeq: String(settled?.seq ?? 0), order: "asc", limit: "1" });
  return arriving !== undefined;
}

/**
 * The Markdown of the chat's last item, when it is a message the desk drew; null: none, or the last
 * is another kind of item. why one item: a plugin's message is small, and the chat's last item is
 * the plugin's unless the user's message is being read, when no news goes out.
 */
export async function lastMessage(bb: Pick<WorkEventsBb, "sdk">, chatThreadId: string): Promise<string | null> {
  const [last] = await bb.sdk.threads.events.list({ threadId: chatThreadId, types: ["item/completed"], order: "desc", limit: "1" });
  return last === undefined ? null : wordsOf(last.data);
}

/** bb's Continue in a chat: the seq of its request, and the id of the request it re-submits. */
type Continue = { seq: number; retryOf: string };

/** The Continue the chat's request `clientRequestId` is; null: it is no Continue. */
export async function continueOf(bb: WorkEventsBb, chatThreadId: string, clientRequestId: string): Promise<Continue | null> {
  const request = await requestBack(bb, chatThreadId, clientRequestId, null);
  return request?.retryOfRequestId === undefined ? null : { seq: request.seq, retryOf: request.retryOfRequestId };
}

/** The message a Continue re-submits, as the user wrote it; null when bb no longer lists it. */
export async function originalOf(bb: WorkEventsBb, chatThreadId: string, { seq, retryOf }: Continue): Promise<z.infer<typeof promptInputsSchema> | null> {
  const original = promptInputsSchema.safeParse((await requestBack(bb, chatThreadId, retryOf, seq))?.input);
  return original.success ? original.data : null;
}

/**
 * The thread's request `requestId`, read back one at a time from before `beforeSeq` (null: from the
 * newest); null: bb lists none. why one a read: a request carries the user's whole message, so a
 * few may pass bb's cap, and the one sought is near the newest.
 */
async function requestBack(bb: WorkEventsBb, threadId: string, requestId: string, beforeSeq: number | null): Promise<(Request & { seq: number }) | null> {
  for (let before = beforeSeq; ; ) {
    const [event] = await bb.sdk.threads.events.list({ threadId, types: ["client/turn/requested"], ...(before === null ? {} : { beforeSeq: String(before) }), order: "desc", limit: "1" });
    if (event === undefined) return null;
    const [request] = parsedRequests([event]);
    if (request?.requestId === requestId) return request;
    before = event.seq;
  }
}

/** The first turn end after `seq`, the end of the work turn that read the request there: a turn's `turn/completed`, failed or not, or a request bb refused at the door; null: none yet. */
async function endAfter(bb: WorkEventsBb, workThreadId: string, seq: number): Promise<TurnEnd | null> {
  const after = { threadId: workThreadId, afterSeq: String(seq), order: "asc", limit: "1" } as const;
  const [[completed], [rejected]] = await Promise.all([bb.sdk.threads.events.list({ ...after, types: ["turn/completed"] }), bb.sdk.threads.events.list({ ...after, types: ["client/turn/rejected"] })]);
  const ends = [
    ...(completed === undefined ? [] : [{ seq: completed.seq, kind: completionSchema.safeParse(completed.data).data?.status === "failed" ? ("failed" as const) : ("completed" as const) }]),
    ...(rejected === undefined ? [] : [{ seq: rejected.seq, kind: "failed" as const }]),
  ];
  return ends.sort((a, b) => a.seq - b.seq)[0] ?? null;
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
const completionSchema = z.object({ status: z.string().optional(), error: z.object({ message: z.string() }).optional() });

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
 * shown), the kind of system message bb marks its own notice with, and its parts, each kept whole
 * for a retry to send again.
 */
const requestSchema = z.object({
  requestId: z.string(),
  retryOfRequestId: z.string().optional(),
  originPluginId: z.string().optional(),
  systemMessageKind: z.string().optional(),
  input: z.array(z.looseObject({ type: z.string(), visibility: z.string().optional() })),
});
const shows = (request: Request): boolean => request.input.some((part) => part.type !== "text" || part.visibility !== "agent-only");
/** Whether a request carries the user's message: one the relay forwarded, which the work thread shows, or bb's retry of one whose failure closed a chat turn (`retried`). */
const isUsers = (bb: WorkEventsBb, request: Request, retried: ReadonlySet<string>): boolean =>
  (request.originPluginId === bb.pluginId && shows(request)) || (request.retryOfRequestId !== undefined && retried.has(request.retryOfRequestId));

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

/**
 * Whether the chat's request `clientRequestId` is bb's own notice, as the one bb sends a thread that
 * becomes another's parent ("[bb system] … is now a child of this thread"): bb marks it on the
 * request with its kind. why gated on its text: only a message that starts as bb's notices do is
 * read for the mark, and the mark, not the text, decides, as the user may type the same words.
 */
export async function isBbNotice(bb: WorkEventsBb, chatThreadId: string, input: readonly { type: string; text?: string }[], clientRequestId: string): Promise<boolean> {
  if (input[0]?.type !== "text" || input[0].text?.startsWith(BB_NOTICE) !== true) return false;
  return (await requestBack(bb, chatThreadId, clientRequestId, null))?.systemMessageKind !== undefined;
}
/** How bb's notices to a thread start (parent-system-messages, bb 0.52). */
const BB_NOTICE = "[bb system]";
