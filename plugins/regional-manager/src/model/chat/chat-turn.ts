// A manager's chat as the relay holds it: its one open turn, from the user's message until the
// manager's work turn that read it ends; the user's messages still waiting in the work thread's
// queue; the failed work turn Continue retries; and whether a failure row stands for the work
// thread's failing streak. Pure: the relay feeds it what the user and the manager do, and what bb
// reads of the work thread on each of its signals, and carries out what it decides
// (server/chat/relay.ts). In memory only: a restart ends an open chat turn as interrupted.
//
// What the user sees: Working while a message of theirs is read, or will be with nobody doing
// anything (queued behind a running turn); failed, with bb's reason and Continue, when the work
// thread failed and nothing of theirs moves until it is retried. A failure always ends the turn:
// bb holds a failed thread's queue by design, and the relay never sends from it.
import { z } from "zod";

/** bb's id of a message queued in the work thread. */
export const queuedMessageIdSchema = z.string().min(1).brand<"queuedMessageId">();
export type QueuedMessageId = z.infer<typeof queuedMessageIdSchema>;

/**
 * What the work thread does for the open chat turn: nothing yet (the user's messages wait in its
 * queue, or behind a retried turn), or it runs the turn that read one, which has `spoke`
 * (crew_reply or crew_end_turn) or not.
 */
type Work = { kind: "waiting" } | { kind: "reading"; spoke: boolean };

/** The failed work turn a chat turn closed on, which Continue retries: its request, and whether it read the user's message (else it ran ahead of their queued ones). */
type Blocked = { request: string; read: boolean };

export type ChatState = {
  /** The open turn, bb's Working; null: none open. */
  turn: Work | null;
  /** The user's messages still waiting in the work thread's queue. They can outlast a turn a failure or Stop closed. */
  queued: ReadonlySet<QueuedMessageId>;
  /** The failed work turn the last turn closed on, while the work thread still reads failed; null: none stands. */
  blockedBy: Blocked | null;
  /** A failure row, or a turn closed failed, stands for the work thread's failing streak. */
  failing: boolean;
};

/** The work thread as bb reads it on a signal: which of the chat's queued messages still wait, which bb gave up sending, and its thread. */
export type WorkNow = {
  left: ReadonlySet<QueuedMessageId>;
  gaveUp: readonly { id: QueuedMessageId; reason: string }[];
  thread: WorkThread;
};

/**
 * The work thread: running, and whether the turn holding the user's latest message has ended (a
 * wake may run after it); idle; or failed, with its latest request, whether that request carries
 * the user's message (or is bb's retry of one), and bb's reason.
 */
export type WorkThread = { kind: "running"; readEnded: boolean } | { kind: "idle" } | { kind: "failed"; request: string | null; ofRead: boolean; reason: string };

/** How the relay passed the user's message on: it runs at once, it waits in the queue, or it waits behind a retried turn that ran ahead of it. */
export type Delivery = { kind: "sent" } | { kind: "queued"; id: QueuedMessageId } | { kind: "behind" };

export type ChatEvent =
  /** The user sent a new message: no earlier failure is what Continue retries now. */
  | { kind: "asked" }
  /** The user's message, or Continue's retry, reached the work thread. */
  | { kind: "forwarded"; delivery: Delivery }
  /** The manager answered with crew_reply, or ended its turn on purpose with crew_end_turn. */
  | { kind: "spoke" }
  /** Stop took back what it could: `left`, the user's messages it couldn't take back, which may still be read. */
  | { kind: "stopped"; left: ReadonlySet<QueuedMessageId> }
  /** bb signalled the work thread, or the tick came, and this is what bb reads of it now. */
  | { kind: "work"; now: WorkNow; signal: Signal };

/** What woke the chat: a turn of the work thread completed (thread.idle) or failed, bb sent a queued message, or the tick. */
export type Signal = { kind: "idle" } | { kind: "failed" } | { kind: "dispatched" } | { kind: "tick" };

/** How the chat turn ends. */
export type Close = { kind: "completed" } | { kind: "failed"; message: string } | { kind: "interrupted" };

/**
 * One step: the chat's next state; `opened`, this step opened its turn; `fallback`, the work turn
 * that read the user's message ended without speaking, so its last words are posted now; `close`,
 * how the turn ended, when it did; `failure`, a failure told in a row of its own, with no turn open.
 */
export type ChatStep = { state: ChatState; opened: boolean; fallback: boolean; close: Close | null; failure: string | null };

/** A chat with nothing open, waiting or standing. */
export const QUIET: ChatState = { turn: null, queued: new Set(), blockedBy: null, failing: false };

export function step(state: ChatState, event: ChatEvent): ChatStep {
  switch (event.kind) {
    case "asked":
      return unchanged({ ...state, blockedBy: null });
    case "forwarded":
      return { ...unchanged(forwarded(state, event.delivery)), opened: state.turn === null };
    case "spoke":
      // why only while reading: a wake's reply while the user's message still waits in the queue doesn't answer it.
      return state.turn?.kind === "reading" ? unchanged({ ...state, turn: { kind: "reading", spoke: true } }) : unchanged(state);
    case "stopped":
      return state.turn === null ? unchanged(state) : closed({ ...state, queued: event.left, blockedBy: null }, { kind: "interrupted" });
    case "work":
      return settled(state, event.now, event.signal);
    default:
      return event satisfies never;
  }
}

/** What Stop takes back: the user's messages still queued, and the work turn reading one, if one runs; a wake running ahead of them is left alone. */
export function stopping(state: ChatState): { takeBack: readonly QueuedMessageId[]; stopWork: boolean } {
  return { takeBack: [...state.queued], stopWork: state.turn?.kind === "reading" };
}

/**
 * The chat as bb reads its work thread now, in order: a message that left the queue (not given up)
 * is being read; the reading turn's end closes the turn, with the fallback when it didn't speak;
 * a new failure closes it as failed, with bb's reason, when it failed the user's message or left
 * some waiting; with no turn open, it is a row of its own, once per failing streak.
 */
function settled(state: ChatState, now: WorkNow, signal: Signal): ChatStep {
  const { thread } = now;
  const lost = now.gaveUp.find(({ id }) => state.queued.has(id));
  const gone = [...state.queued].filter((id) => !now.left.has(id) && !now.gaveUp.some((each) => each.id === id));
  // why not on an idle while nothing runs: bb drains the queue as a turn completes, and its queue
  // hides a message it has claimed before it records the message's turn (bb 0.52, seen live), so
  // the message may not be sent yet; message.dispatched follows once it is, and the tick backs it up.
  const claimable = signal.kind === "idle" && thread.kind !== "running";
  const dispatched = gone.length > 0 && !claimable;
  const queued = new Set([...state.queued].filter((id) => now.left.has(id) || (claimable && gone.includes(id))));
  const before = dispatched ? READING : state.turn;
  // why compared with blockedBy: a failure the chat already closed on still reads failed until Continue's retry runs.
  const failure = thread.kind === "failed" && thread.request !== state.blockedBy?.request ? thread : null;
  const readEnded = before?.kind === "reading" && failure?.ofRead !== true && (thread.kind !== "running" || thread.readEnded);
  const turn = readEnded ? WAITING : before;
  const next: ChatState = {
    turn,
    queued,
    blockedBy: thread.kind === "failed" ? state.blockedBy : null,
    failing: state.failing && signal.kind !== "idle" && !readEnded && thread.kind !== "idle",
  };
  const opened = dispatched && state.turn === null;
  const fallback = readEnded && before.kind === "reading" && !before.spoke;
  if (turn !== null && lost !== undefined) return { ...closed(next, { kind: "failed", message: lost.reason }), opened, fallback };
  if (turn !== null && failure !== null && (failure.ofRead || queued.size > 0)) {
    const blockedBy = failure.request === null ? null : { request: failure.request, read: failure.ofRead };
    return { ...closed({ ...next, blockedBy, failing: true }, { kind: "failed", message: failure.reason }), opened, fallback };
  }
  const close: Close | null = turn?.kind === "waiting" && queued.size === 0 ? { kind: "completed" } : null;
  const after = close === null ? next : { ...next, turn: null };
  // why only with no turn open: a failure the open turn waits through isn't the user's to retry.
  if (after.turn !== null || failure === null || after.failing) return { state: after, opened, fallback, close, failure: null };
  return { state: { ...after, failing: true }, opened, fallback, close, failure: failure.reason };
}

const READING: Work = { kind: "reading", spoke: false };
const WAITING: Work = { kind: "waiting" };

function forwarded(state: ChatState, delivery: Delivery): ChatState {
  switch (delivery.kind) {
    case "sent":
      // why a fresh reading: the work turn reading this message owes it an answer of its own.
      return { ...state, turn: READING };
    case "queued":
      return { ...state, turn: state.turn ?? WAITING, queued: new Set([...state.queued, delivery.id]) };
    case "behind":
      return { ...state, turn: state.turn ?? WAITING };
    default:
      return delivery satisfies never;
  }
}

const closed = (state: ChatState, close: Close): ChatStep => ({ ...unchanged({ ...state, turn: null }), close });
const unchanged = (state: ChatState): ChatStep => ({ state, opened: false, fallback: false, close: null, failure: null });
