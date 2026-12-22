import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { queuedMessageIdSchema, type ChatState, type Fallback, type TurnEnd, type WorkNow, type WorkThread } from "../../model/chat/chat-turn.ts";
import { promptInputsSchema, type PromptInputs } from "../../model/chat/prompt-input.ts";
import { latestTurnSeq, type TurnsBb } from "../agents/threads.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type EventsList = Threads["events"]["list"];

export type WorkEventsBb = TurnsBb & {
  pluginId: string;
  sdk: { threads: { events: { list(args: Parameters<EventsList>[0]): Promise<readonly { seq: number; data: unknown }[]> } } };
};

export type WorkBb = WorkEventsBb & {
  sdk: {
    threads: {
      get(args: { threadId: string }): Promise<{ status: Awaited<ReturnType<Threads["get"]>>["status"] }>;
      queuedMessages: { list(args: { threadId: string }): Promise<readonly { id: string; state: string; failureReason: string | null }[]> };
    };
  };
};

const PAGE = 10;
const READ_CAP = 8 * 1024 * 1024;
const REQUEST_FIELDS = 64 * 1024;

const NO_REASON = "My work turn failed.";
const GAVE_UP = "bb gave up sending it.";

export async function readWork(bb: WorkBb, workThreadId: string, state: ChatState, announced: string | null): Promise<WorkNow> {
  const [{ status }, gaveUp, requests] = await Promise.all([bb.sdk.threads.get({ threadId: workThreadId }), gaveUpOf(bb, workThreadId, state), usersRequests(bb, workThreadId, state)]);
  return { gaveUp, requests, thread: await threadNow(bb, workThreadId, status, state, announced) };
}

async function gaveUpOf(bb: WorkBb, workThreadId: string, state: ChatState): Promise<WorkNow["gaveUp"]> {
  if (state.queued.size === 0) return [];
  const queue = await bb.sdk.threads.queuedMessages.list({ threadId: workThreadId });
  return queue.flatMap(({ id, state: rowState, failureReason }) => {
    const queued = queuedMessageIdSchema.parse(id);
    return state.queued.has(queued) && rowState === "failed_exhausted" ? [{ id: queued, reason: failureReason ?? GAVE_UP }] : [];
  });
}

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

export function ensureReadable(input: PromptInputs): void {
  const bytes = new TextEncoder().encode(JSON.stringify(input)).length;
  if (bytes > READ_CAP - REQUEST_FIELDS) throw new Error(`your message is ${(bytes / 1024 / 1024).toFixed(1)} MiB, and bb reads one back only under 8 MiB. Send it in parts, or attach it as a file.`);
}

export async function readsUsersMessage(bb: WorkEventsBb, workThreadId: string, state: ChatState): Promise<boolean> {
  return (await usersRequests(bb, workThreadId, state)).some(({ end }) => end === null);
}

async function threadNow(bb: WorkEventsBb, workThreadId: string, status: Awaited<ReturnType<WorkBb["sdk"]["threads"]["get"]>>["status"], state: ChatState, announced: string | null): Promise<WorkThread> {
  switch (status) {
    case "idle":
    case "pending":
      return { kind: "idle" };
    case "error": {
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
      status satisfies never;
      return { kind: "running" };
  }
}

export async function requestBound(bb: WorkEventsBb, workThreadId: string): Promise<number> {
  const [latest] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["turn/started", "turn/completed", "client/turn/rejected"], order: "desc", limit: "1" });
  return latest?.seq ?? 0;
}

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

export async function messageArriving(bb: WorkEventsBb, chatThreadId: string): Promise<boolean> {
  const [settled] = await bb.sdk.threads.events.list({ threadId: chatThreadId, types: ["turn/input/accepted", "client/turn/rejected"], order: "desc", limit: "1" });
  const [arriving] = await bb.sdk.threads.events.list({ threadId: chatThreadId, types: ["client/turn/requested"], afterSeq: String(settled?.seq ?? 0), order: "asc", limit: "1" });
  return arriving !== undefined;
}

type Continue = { seq: number; retryOf: string };

export async function continueOf(bb: WorkEventsBb, chatThreadId: string, clientRequestId: string): Promise<Continue | null> {
  const request = await requestBack(bb, chatThreadId, clientRequestId, null);
  return request?.retryOfRequestId === undefined ? null : { seq: request.seq, retryOf: request.retryOfRequestId };
}

export async function originalOf(bb: WorkEventsBb, chatThreadId: string, { seq, retryOf }: Continue): Promise<z.infer<typeof promptInputsSchema> | null> {
  const original = promptInputsSchema.safeParse((await requestBack(bb, chatThreadId, retryOf, seq))?.input);
  return original.success ? original.data : null;
}

async function requestBack(bb: WorkEventsBb, threadId: string, requestId: string, beforeSeq: number | null): Promise<(Request & { seq: number }) | null> {
  for (let before = beforeSeq; ; ) {
    const [event] = await bb.sdk.threads.events.list({ threadId, types: ["client/turn/requested"], ...(before === null ? {} : { beforeSeq: String(before) }), order: "desc", limit: "1" });
    if (event === undefined) return null;
    const [request] = parsedRequests([event]);
    if (request?.requestId === requestId) return request;
    before = event.seq;
  }
}

async function endAfter(bb: WorkEventsBb, workThreadId: string, seq: number): Promise<TurnEnd | null> {
  const after = { threadId: workThreadId, afterSeq: String(seq), order: "asc", limit: "1" } as const;
  const [[completed], [rejected]] = await Promise.all([bb.sdk.threads.events.list({ ...after, types: ["turn/completed"] }), bb.sdk.threads.events.list({ ...after, types: ["client/turn/rejected"] })]);
  const ends = [
    ...(completed === undefined ? [] : [{ seq: completed.seq, kind: completionSchema.safeParse(completed.data).data?.status === "failed" ? ("failed" as const) : ("completed" as const) }]),
    ...(rejected === undefined ? [] : [{ seq: rejected.seq, kind: "failed" as const }]),
  ];
  return ends.sort((a, b) => a.seq - b.seq)[0] ?? null;
}

async function reasonAfter(bb: WorkEventsBb, workThreadId: string, seq: number): Promise<string> {
  const after = { threadId: workThreadId, afterSeq: String(seq), order: "desc", limit: "1" } as const;
  const [[error], [end]] = await Promise.all([bb.sdk.threads.events.list({ ...after, types: ["system/error", "provider/error"] }), bb.sdk.threads.events.list({ ...after, types: ["turn/completed"] })]);
  return errorTextOf(error?.data) ?? completionSchema.safeParse(end?.data).data?.error?.message ?? NO_REASON;
}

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

export const isShown = (data: unknown): boolean => {
  const request = requestSchema.safeParse(data);
  return request.success && shows(request.data);
};

const parsedRequests = (events: readonly { seq: number; data: unknown }[]) =>
  events.flatMap(({ seq, data }) => {
    const request = requestSchema.safeParse(data);
    return request.success ? [{ seq, ...request.data }] : [];
  });

type Request = z.infer<typeof requestSchema>;
const requestSchema = z.object({
  requestId: z.string(),
  retryOfRequestId: z.string().optional(),
  originPluginId: z.string().optional(),
  systemMessageKind: z.string().optional(),
  input: z.array(z.looseObject({ type: z.string(), visibility: z.string().optional() })),
});
const shows = (request: Request): boolean => request.input.some((part) => part.type !== "text" || part.visibility !== "agent-only");
const isUsers = (bb: WorkEventsBb, request: Request, retried: ReadonlySet<string>): boolean =>
  (request.originPluginId === bb.pluginId && shows(request)) || (request.retryOfRequestId !== undefined && retried.has(request.retryOfRequestId));

export const wordsOf = (data: unknown): string | null => {
  const message = agentMessageSchema.safeParse(data);
  return message.success && message.data.parentToolCallId === undefined ? message.data.item.text : null;
};
const agentMessageSchema = z.object({ parentToolCallId: z.string().optional(), item: z.object({ type: z.literal("agentMessage"), text: z.string().refine((text) => text.trim() !== "") }) });

export async function isBbNotice(bb: WorkEventsBb, chatThreadId: string, input: readonly { type: string; text?: string }[], clientRequestId: string): Promise<boolean> {
  if (input[0]?.type !== "text" || input[0].text?.startsWith(BB_NOTICE) !== true) return false;
  return (await requestBack(bb, chatThreadId, clientRequestId, null))?.systemMessageKind !== undefined;
}
const BB_NOTICE = "[bb system]";
