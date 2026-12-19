// A manager's chat as the relay holds it: its one open turn, from the user's message until every
// work turn that read one of theirs has ended; the queue rows it waits on; a floor over the work
// thread's log, after which the user's requests are this turn's to account for; the requests the
// manager answered; the failed work turn Continue retries; whether a failure row stands for the
// work thread's failing streak; and a question's card that holds the turn open. Pure: the relay feeds it what the user and the manager do, what
// bb announces of the queue rows, and what bb reads of the work thread, and carries out what it
// decides (server/chat/relay.ts). In memory only, but for a refusal, which the relay keeps in the
// store: a restart ends an open chat turn as interrupted.
//
// The two rules the rest rests on. A queue row's fate is only what bb says of it: sent
// (message.dispatched), removed (message.cancelled), or given up (failed_exhausted in its list); a
// row missing from the list is no evidence, as bb hides one it has claimed. And each answer belongs
// to the request it answers: the turn walks the user's requests after its floor in order, so no
// work turn that ended before the floor is ever posted. And a card holds its turn open until it
// settles: bb rejects a card whose turn ends, and leaves its row standing in place of the composer.
import { z } from "zod";
import type { Written } from "./note.ts";

/** bb's id of a message queued in the work thread. */
export const queuedMessageIdSchema = z.string().min(1).brand<"queuedMessageId">();
export type QueuedMessageId = z.infer<typeof queuedMessageIdSchema>;

/**
 * A queue row the turn waits on: the user's message, or bb's retry of one, whose request will come
 * after the work thread's event at `after`; or bb's retry of a wake that ran ahead of their messages.
 */
export type Row = { kind: "message"; after: number } | { kind: "wake" };

/**
 * A message of the user's bb refused for the work thread, nothing having read it: bb's reason. why
 * no message: Continue under the turn that failed on it sends nothing, and says to send it again.
 */
export type Refused = { reason: string };

/** The failed work turn a chat turn closed on, which Continue retries: its request, and whether it read the user's message (else it ran ahead of their queued ones). */
type Blocked = { request: string; read: boolean };

export type ChatState = {
  /** A turn is open: bb's Working. */
  open: boolean;
  /** Every queue row the chat waits on, until bb says what became of it. They can outlast a turn a failure or Stop closed. */
  queued: ReadonlyMap<QueuedMessageId, Row>;
  /** The user's requests after this seq of the work thread are the turn's to account for; null: none of theirs is recorded and unaccounted. */
  floor: number | null;
  /** The seqs of the user's requests the manager spoke for (crew_reply or crew_end_turn), so their words are never posted. */
  answered: ReadonlySet<number>;
  /** The latest crew_reply refused in the work turn that read each of the user's requests, by the request's seq: its fallback posts that, not the turn's last words. */
  tried: ReadonlyMap<number, Written>;
  /** A work turn read one of the user's messages in this chat turn. */
  read: boolean;
  /** The user's requests whose failure closed a chat turn: bb's retries name them, and carry the user's message too. */
  retried: ReadonlySet<string>;
  /** The failed work turn the last turn closed on, while the work thread still reads failed; null: none stands. */
  blockedBy: Blocked | null;
  /** A failure row, or a turn closed failed, stands for the work thread's failing streak. */
  failing: boolean;
  /**
   * A message of the user's bb refused for the work thread, with bb's reason: one sent into the open
   * turn, which then ends failed; or the one the last turn failed on, until the user sends anew.
   * Continue under that turn sends nothing. Null: none.
   */
  refused: Refused | null;
  /** A question's card waits in the open turn, holding it open: the close it holds back until the card settles (null: none yet). Null: no card. */
  card: { held: Close | null } | null;
};

/**
 * The work thread as bb reads it for the chat: the rows it waits on that bb gave up sending; the
 * user's requests after the floor, oldest first, each with its work turn's end (null: not yet;
 * read up to the first that hasn't), none while the floor is null; and the thread.
 */
export type WorkNow = {
  gaveUp: readonly { id: QueuedMessageId; reason: string }[];
  requests: readonly { seq: number; end: TurnEnd | null }[];
  thread: WorkThread;
};

/**
 * A work turn's end: its seq, which requests bb steered into one turn share, and how it ended: it
 * completed (or was interrupted, when its words are as far as it got), or failed (or bb refused its
 * request).
 */
export type TurnEnd = { seq: number; kind: "completed" | "failed" };

/**
 * The work thread: running, idle, or failed, with its latest request, whether that request carries
 * the user's message (or is bb's retry of one), and bb's reason. The request is null when there is
 * none, or when it isn't read as no turn of the chat's is open or blocked: a failure then only adds
 * its row.
 */
export type WorkThread = { kind: "running" } | { kind: "idle" } | { kind: "failed"; request: { id: string; ofRead: boolean } | null; reason: string };

/**
 * How the relay passed the user's message on: bb recorded it, or Continue's retry of it, as a
 * request after the work thread's event at `after`; it waits in the queue as `row`; or Continue's
 * retry of a wake runs ahead of their queued messages.
 */
export type Delivery = { kind: "sent"; after: number } | { kind: "queued"; id: QueuedMessageId; row: Row } | { kind: "ahead" };

export type ChatEvent =
  /** The user sent a new message: no earlier failure is what Continue retries now. */
  | { kind: "asked" }
  /** bb refused to take the user's message for the work thread, for `reason`: nothing will answer it. */
  | ({ kind: "refused" } & Refused)
  /** The user's message, or Continue's retry, reached the work thread. */
  | { kind: "forwarded"; delivery: Delivery }
  /** bb sent a queue row (message.dispatched): its request is recorded. */
  | { kind: "dispatched"; id: QueuedMessageId }
  /** A queue row was removed before it was sent (message.cancelled). */
  | { kind: "cancelled"; id: QueuedMessageId }
  /** The manager answered with crew_reply, or ended its turn on purpose with crew_end_turn, in the work turn that read the requests at `requests` (shown or not: a retry's "Please continue." counts). */
  | { kind: "spoke"; requests: readonly number[] }
  /** crew_reply refused what the manager wrote, in the work turn that read the requests at `requests`. */
  | { kind: "tried"; requests: readonly number[]; written: Written }
  /** Stop took back what it could: `left`, the user's messages it couldn't take back, which may still be read. */
  | { kind: "stopped"; left: ReadonlySet<QueuedMessageId> }
  /** What bb reads of the work thread now. */
  | { kind: "work"; now: WorkNow }
  /** A question's card was shown in the chat, opening a turn when none is open. */
  | { kind: "card-shown" }
  /** The card was answered, or set aside (Stop, a reload). */
  | { kind: "card-settled" };

/** How the chat turn ends. */
export type Close = { kind: "completed" } | { kind: "failed"; message: string } | { kind: "interrupted" };

/**
 * One step: the chat's next state; `opened`, this step opened its turn; `fallbacks`, the user's
 * requests whose work turns ended without speaking, oldest first, whose last words are posted now;
 * `close`, how the turn ended, when it did; `failure`, a failure told in a row of its own, with no
 * turn open.
 */
export type ChatStep = { state: ChatState; opened: boolean; fallbacks: readonly Fallback[]; close: Close | null; failure: string | null };

/**
 * A request of the user's whose work turn ended with nobody speaking for it: its seq, and its work
 * turn's end, between which that turn's last words are; and the reply that turn tried to send,
 * refused (null: none), which the fallback posts instead.
 */
export type Fallback = { request: number; end: number; tried: Written | null };

/** A chat with nothing open, waiting or standing. */
export const QUIET: ChatState = { open: false, queued: new Map(), floor: null, answered: new Set(), tried: new Map(), read: false, retried: new Set(), blockedBy: null, failing: false, refused: null, card: null };

export function step(state: ChatState, event: ChatEvent): ChatStep {
  switch (event.kind) {
    case "asked":
      // why a refusal stays while the turn is open: the turn still ends failed on it, whatever the user sends after.
      return unchanged({ ...state, blockedBy: null, refused: state.open ? state.refused : null });
    case "refused":
      // why the first one in an open turn: the turn fails on it.
      return unchanged({ ...state, refused: state.open && state.refused !== null ? state.refused : { reason: event.reason } });
    case "forwarded":
      return { ...unchanged(forwarded(state, event.delivery)), opened: !state.open };
    case "dispatched":
      return dispatched(state, event.id);
    case "cancelled":
      return unchanged({ ...state, queued: without(state.queued, [event.id]) });
    case "spoke":
      // why only while the chat waits on something: a wake's reply with nothing of the user's open answers none of their requests.
      return unchanged(state.open || state.queued.size > 0 ? { ...state, answered: new Set([...state.answered, ...event.requests]) } : state);
    case "tried":
      // why only while the chat waits on something, as spoke: a wake's refused reply stands for none of the user's requests.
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

/**
 * Whether an answer now is the last of the user's messages the open turn waits on: none of theirs
 * waits in the queue. why a card doesn't count: it holds the turn open for its own answer, not for
 * the manager's, so the answer is still the user's last.
 */
export const answersLast = (state: ChatState): boolean => state.queued.size === 0;

/**
 * What holds the chat's turn: the user's message, while any of theirs waits in the queue or is
 * unaccounted for after the floor, even under a card the manager asked meanwhile; else a question's
 * card; or nothing.
 */
export function holderOf(state: ChatState): "reading" | "card" | "none" {
  if (!state.open) return "none";
  const usersWaiting = state.floor !== null || [...state.queued.values()].some(({ kind }) => kind === "message");
  return state.card === null || usersWaiting ? "reading" : "card";
}

/** What Stop takes back: the user's messages still queued; and whether a request of theirs after the floor may be unread, which Stop confirms with a read before it stops the work thread. A wake running ahead of them is left alone. */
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

/** bb sent a row the chat waits on: the user's message (or its retry) is read from its request on, reopening a turn a failure or Stop closed; a wake's retry only leaves the queue. */
function dispatched(state: ChatState, id: QueuedMessageId): ChatStep {
  const row = state.queued.get(id);
  if (row === undefined) return unchanged(state);
  const queued = without(state.queued, [id]);
  if (row.kind === "wake") return unchanged({ ...state, queued });
  return { ...unchanged({ ...state, queued, open: true, floor: state.floor ?? row.after }), opened: !state.open };
}

/**
 * The chat as bb reads its work thread now, in order: each of the user's requests after the floor
 * whose turn ended is accounted for, its last words posted when the manager didn't speak for it;
 * then a row bb gave up on closes the turn as failed with bb's reason; a new failure closes it as
 * failed when it failed the user's message or left some waiting; and the turn closes once nothing
 * of the user's waits or is read, completed when something was read, stopped when nothing was.
 * With no turn open, a new failure is a row of its own, once per failing streak.
 */
function settled(state: ChatState, now: WorkNow): ChatStep {
  const { thread } = now;
  const lost = now.gaveUp.find(({ id }) => state.queued.has(id));
  const walk = walked(state, now.requests);
  // why compared with blockedBy: a failure the chat already closed on still reads failed until Continue's retry runs.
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
  // why not while a card waits: the card's settle closes the turn, completed, once nothing of the user's waits.
  const close: Close | null = state.open && state.card === null && next.queued.size === 0 && next.floor === null ? { kind: next.read ? "completed" : "interrupted" } : null;
  const after = close === null ? unchanged(next) : closed(next, close);
  // why only with no turn open: a failure the open turn waits through isn't the user's to retry.
  if (after.state.open || failure === null || after.state.failing) return shown(after);
  return shown({ ...after, state: { ...after.state, failing: true }, failure: failure.reason });
}

/**
 * The user's requests after the floor, walked oldest first up to the first whose turn hasn't ended:
 * the floor moves over each that ended, and is null once none is left unended; `fallbacks`, for
 * each work turn that completed with nobody speaking for a request it read, the first such
 * request, with the reply that turn tried to send; `passed`, every one it moved over; `read`, one completed. why one per turn: requests bb
 * steered into one work turn share its end, and its last words answer them all.
 */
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

/** How many requests, from the first, have ended. */
const prefixEnded = (requests: WorkNow["requests"]): number => {
  const unended = requests.findIndex(({ end }) => end === null);
  return unended === -1 ? requests.length : unended;
};

/** The turn closes failed on the work thread's failure: Continue retries that failed turn, and bb's retries of the user's message carry it too. */
function closedOn(state: ChatState, failure: Extract<WorkThread, { kind: "failed" }>): ChatStep {
  const { request } = failure;
  const retried = request?.ofRead === true ? new Set([...state.retried, request.id]) : state.retried;
  const blockedBy = request === null ? null : { request: request.id, read: request.ofRead };
  return closed({ ...state, retried, blockedBy, failing: true }, { kind: "failed", message: failure.reason });
}

/**
 * The card settled: the turn closes as the card held it back (a failure, Stop), or, with nothing of
 * the user's waiting or read, completed; else it stays open for what of the user's it waits on.
 */
function cardSettled(state: ChatState): ChatStep {
  if (state.card === null) return unchanged(state);
  const free: ChatState = { ...state, card: null };
  if (state.card.held !== null) return closed(free, state.card.held);
  return free.queued.size === 0 && free.floor === null ? closed(free, { kind: "completed" }) : unchanged(free);
}

/** The rows, each message's bound raised to `passed`: a request the walk passed is no row's still to come. */
const raised = (queued: ChatState["queued"], passed: number | undefined): ChatState["queued"] =>
  passed === undefined ? queued : new Map([...queued].map(([id, row]) => [id, row.kind === "message" ? { kind: "message", after: Math.max(row.after, passed) } : row]));
const without = (queued: ChatState["queued"], ids: readonly QueuedMessageId[]): ChatState["queued"] => new Map([...queued].filter(([id]) => !ids.includes(id)));
/**
 * The turn ends as `close`. why a completed one with a refused message ends failed, keeping it:
 * nothing answered that message, and Continue under the failed turn says to send it again. Any other close
 * drops it. why a card holds the close back, its turn left open: a turn that ends under a card leaves
 * its row standing in place of the composer (bb 0.52, measured live); the card's settle closes it.
 * A failure it held back stays the close; otherwise the latest does.
 */
function closed(state: ChatState, close: Close): ChatStep {
  const refused = close.kind === "completed" ? state.refused : null;
  const final: Close = refused === null ? close : { kind: "failed", message: refused.reason };
  const ended: ChatState = { ...state, floor: null, read: false, refused };
  if (state.card !== null) return unchanged({ ...ended, card: { held: state.card.held?.kind === "failed" ? state.card.held : final } });
  return { ...unchanged({ ...ended, open: false }), close: final };
}
const unchanged = (state: ChatState): ChatStep => ({ state, opened: false, fallbacks: [], close: null, failure: null });
