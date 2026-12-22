import { z } from "zod";
import type { Written } from "./note.ts";

export const queuedMessageIdSchema = z.string().min(1).brand<"queuedMessageId">();
export type QueuedMessageId = z.infer<typeof queuedMessageIdSchema>;

export type Row = { kind: "message"; after: number } | { kind: "wake" };

export type Refused = { reason: string };

type Blocked = { request: string; read: boolean };

export type ChatState = {
  open: boolean;
  queued: ReadonlyMap<QueuedMessageId, Row>;
  floor: number | null;
  answered: ReadonlySet<number>;
  tried: ReadonlyMap<number, Written>;
  read: boolean;
  retried: ReadonlySet<string>;
  blockedBy: Blocked | null;
  failing: boolean;
  refused: Refused | null;
  card: { held: Close | null } | null;
};

export type WorkNow = {
  gaveUp: readonly { id: QueuedMessageId; reason: string }[];
  requests: readonly { seq: number; end: TurnEnd | null }[];
  thread: WorkThread;
};

export type TurnEnd = { seq: number; kind: "completed" | "failed" };

export type WorkThread = { kind: "running" } | { kind: "idle" } | { kind: "failed"; request: { id: string; ofRead: boolean } | null; reason: string };

export type Delivery = { kind: "sent"; after: number } | { kind: "queued"; id: QueuedMessageId; row: Row } | { kind: "ahead" };

export type ChatEvent =
  | { kind: "asked" }
  | ({ kind: "refused" } & Refused)
  | { kind: "forwarded"; delivery: Delivery }
  | { kind: "dispatched"; id: QueuedMessageId }
  | { kind: "cancelled"; id: QueuedMessageId }
  | { kind: "spoke"; requests: readonly number[] }
  | { kind: "tried"; requests: readonly number[]; written: Written }
  | { kind: "stopped"; left: ReadonlySet<QueuedMessageId> }
  | { kind: "work"; now: WorkNow }
  | { kind: "card-shown" }
  | { kind: "card-settled" };

export type Close = { kind: "completed" } | { kind: "failed"; message: string } | { kind: "interrupted" };

export type ChatStep = { state: ChatState; opened: boolean; fallbacks: readonly Fallback[]; close: Close | null; failure: string | null };

export type Fallback = { request: number; end: number; tried: Written | null };

export const QUIET: ChatState = { open: false, queued: new Map(), floor: null, answered: new Set(), tried: new Map(), read: false, retried: new Set(), blockedBy: null, failing: false, refused: null, card: null };

export function step(state: ChatState, event: ChatEvent): ChatStep {
  switch (event.kind) {
    case "asked":
      return unchanged({ ...state, blockedBy: null, refused: state.open ? state.refused : null });
    case "refused":
      return unchanged({ ...state, refused: state.open && state.refused !== null ? state.refused : { reason: event.reason } });
    case "forwarded":
      return { ...unchanged(forwarded(state, event.delivery)), opened: !state.open };
    case "dispatched":
      return dispatched(state, event.id);
    case "cancelled":
      return unchanged({ ...state, queued: without(state.queued, [event.id]) });
    case "spoke":
      return unchanged(state.open || state.queued.size > 0 ? { ...state, answered: new Set([...state.answered, ...event.requests]) } : state);
    case "tried":
      return unchanged(state.open || state.queued.size > 0 ? { ...state, tried: new Map([...state.tried, ...event.requests.map((seq) => [seq, event.written] as const)]) } : state);
    case "stopped":
      return state.open ? closed({ ...state, queued: new Map([...state.queued].filter(([id]) => event.left.has(id))), blockedBy: null }, { kind: "interrupted" }) : unchanged(state);
    case "work":
      return settled(state, event.now);
    case "card-shown":
      return { ...unchanged({ ...state, open: true, card: { held: null } }), opened: !state.open };
    case "card-settled":
      return cardSettled(state);
    default:
      return event satisfies never;
  }
}

export function holderOf(state: ChatState): "reading" | "card" | "none" {
  if (!state.open) return "none";
  const usersWaiting = state.floor !== null || [...state.queued.values()].some(({ kind }) => kind === "message");
  return state.card === null || usersWaiting ? "reading" : "card";
}

export function stopping(state: ChatState): { takeBack: readonly QueuedMessageId[]; stopWork: boolean } {
  return { takeBack: [...state.queued].flatMap(([id, row]) => (row.kind === "message" ? [id] : [])), stopWork: state.floor !== null };
}

function forwarded(state: ChatState, delivery: Delivery): ChatState {
  const opened = { ...state, open: true };
  switch (delivery.kind) {
    case "sent":
      return { ...opened, floor: state.floor ?? delivery.after };
    case "queued":
      return { ...opened, queued: new Map([...state.queued, [delivery.id, delivery.row]]) };
    case "ahead":
      return opened;
    default:
      return delivery satisfies never;
  }
}

function dispatched(state: ChatState, id: QueuedMessageId): ChatStep {
  const row = state.queued.get(id);
  if (row === undefined) return unchanged(state);
  const queued = without(state.queued, [id]);
  if (row.kind === "wake") return unchanged({ ...state, queued });
  return { ...unchanged({ ...state, queued, open: true, floor: state.floor ?? row.after }), opened: !state.open };
}

function settled(state: ChatState, now: WorkNow): ChatStep {
  const { thread } = now;
  const lost = now.gaveUp.find(({ id }) => state.queued.has(id));
  const walk = walked(state, now.requests);
  const failure = thread.kind === "failed" && (state.blockedBy === null || thread.request?.id !== state.blockedBy.request) ? thread : null;
  const next: ChatState = {
    ...state,
    queued: raised(without(state.queued, now.gaveUp.map(({ id }) => id)), walk.passed.at(-1)),
    floor: walk.floor,
    answered: new Set([...state.answered].filter((seq) => !walk.passed.includes(seq))),
    tried: new Map([...state.tried].filter(([seq]) => !walk.passed.includes(seq))),
    read: state.read || walk.read,
    blockedBy: thread.kind === "failed" ? state.blockedBy : null,
    failing: state.failing && thread.kind !== "idle" && !walk.read,
  };
  const shown = (step: ChatStep): ChatStep => ({ ...step, fallbacks: walk.fallbacks });
  if (state.open && lost !== undefined) return shown(closed(next, { kind: "failed", message: lost.reason }));
  if (state.open && failure !== null && (failure.request?.ofRead === true || next.queued.size > 0)) return shown(closedOn(next, failure));
  const close: Close | null = state.open && state.card === null && next.queued.size === 0 && next.floor === null ? { kind: next.read ? "completed" : "interrupted" } : null;
  const after = close === null ? unchanged(next) : closed(next, close);
  if (after.state.open || failure === null || after.state.failing) return shown(after);
  return shown({ ...after, state: { ...after.state, failing: true }, failure: failure.reason });
}

function walked(state: ChatState, requests: WorkNow["requests"]): { floor: number | null; fallbacks: Fallback[]; passed: number[]; read: boolean } {
  const ended = requests.slice(0, prefixEnded(requests));
  const completed = ended.flatMap(({ seq, end }) => (end?.kind === "completed" ? [{ seq, end: end.seq }] : []));
  const unanswered = completed.filter(({ seq }) => !state.answered.has(seq));
  const last = ended.at(-1)?.seq ?? state.floor;
  return {
    floor: ended.length === requests.length ? null : last,
    fallbacks: unanswered.filter(({ end }, at) => unanswered.findIndex((other) => other.end === end) === at).map(({ seq, end }) => ({ request: seq, end, tried: state.tried.get(seq) ?? null })),
    passed: ended.map(({ seq }) => seq),
    read: completed.length > 0,
  };
}

const prefixEnded = (requests: WorkNow["requests"]): number => {
  const unended = requests.findIndex(({ end }) => end === null);
  return unended === -1 ? requests.length : unended;
};

function closedOn(state: ChatState, failure: Extract<WorkThread, { kind: "failed" }>): ChatStep {
  const { request } = failure;
  const retried = request?.ofRead === true ? new Set([...state.retried, request.id]) : state.retried;
  const blockedBy = request === null ? null : { request: request.id, read: request.ofRead };
  return closed({ ...state, retried, blockedBy, failing: true }, { kind: "failed", message: failure.reason });
}

function cardSettled(state: ChatState): ChatStep {
  if (state.card === null) return unchanged(state);
  const free: ChatState = { ...state, card: null };
  if (state.card.held !== null) return closed(free, state.card.held);
  return free.queued.size === 0 && free.floor === null ? closed(free, { kind: "completed" }) : unchanged(free);
}

const raised = (queued: ChatState["queued"], passed: number | undefined): ChatState["queued"] =>
  passed === undefined ? queued : new Map([...queued].map(([id, row]) => [id, row.kind === "message" ? { kind: "message", after: Math.max(row.after, passed) } : row]));
const without = (queued: ChatState["queued"], ids: readonly QueuedMessageId[]): ChatState["queued"] => new Map([...queued].filter(([id]) => !ids.includes(id)));
function closed(state: ChatState, close: Close): ChatStep {
  const refused = close.kind === "completed" ? state.refused : null;
  const final: Close = refused === null ? close : { kind: "failed", message: refused.reason };
  const ended: ChatState = { ...state, floor: null, read: false, refused };
  if (state.card !== null) return unchanged({ ...ended, card: { held: state.card.held?.kind === "failed" ? state.card.held : final } });
  return { ...unchanged({ ...ended, open: false }), close: final };
}
const unchanged = (state: ChatState): ChatStep => ({ state, opened: false, fallbacks: [], close: null, failure: null });
