// A manager's chat as the relay holds it: its one open turn, from the user's message until the
// manager's work turn that read it ends, and whether a failure row stands for the wakes failing since
// the last work turn that completed. Pure: the relay feeds it what bb reports and carries out what it
// decides (server/chat/relay.ts). In memory only: a restart ends an open chat turn as interrupted.
import { z } from "zod";

/** bb's id of a message queued in the work thread. */
export const queuedMessageIdSchema = z.string().min(1).brand<"queuedMessageId">();
export type QueuedMessageId = z.infer<typeof queuedMessageIdSchema>;

/**
 * What the work thread does for the chat turn: nothing yet (its messages wait in the queue), or it
 * runs the turn that read one, which has `spoke` (crew_reply or crew_end_turn) or not.
 */
export type Work = { kind: "waiting" } | { kind: "reading"; spoke: boolean };

/** An open chat turn: the messages it forwarded that the work thread hasn't read yet, and what the work thread does for it. */
export type ChatTurn = { queued: ReadonlySet<QueuedMessageId>; work: Work };

/** A chat: its open turn (null: none), and whether a failure row stands for the wakes failing since a work turn last completed. */
export type ChatState = { turn: ChatTurn | null; failing: boolean };

/** How a turn of the work thread ended. */
export type WorkEnd = { kind: "completed" } | { kind: "failed"; message: string };

export type ChatEvent =
  /** The user's message reached the work thread: it ran at once, or it waits in its queue. */
  | { kind: "forwarded"; delivery: { kind: "sent" } | { kind: "queued"; id: QueuedMessageId } }
  /** A message bb had queued left the queue: the work thread's next turn reads it. */
  | { kind: "dispatched"; id: QueuedMessageId }
  /** bb gave up sending a queued message: it will never reach the work thread. */
  | { kind: "undeliverable"; id: QueuedMessageId; reason: string }
  /** The manager answered with crew_reply, or ended its turn on purpose with crew_end_turn. */
  | { kind: "spoke" }
  /** The work turn that read the user's latest message ended, as the work thread's events show it. */
  | { kind: "read-ended"; how: WorkEnd }
  /** Another turn of the work thread ended: a wake's, or one whose end bb announced after the next began. */
  | { kind: "other-ended"; how: WorkEnd }
  /** Stop took back the turn's queued messages and stopped the work turn reading one. */
  | { kind: "stopped" }
  /** bb reads the work thread settled, idle or failed, with none of the turn's messages queued: whatever ended it was missed. */
  | { kind: "settled"; how: WorkEnd };

/** How the chat turn ends. */
export type Close = { kind: "completed" } | { kind: "failed"; message: string } | { kind: "interrupted" };

/**
 * One step: the chat's next state; `opened`, this step opened its turn; `fallback`, a work turn that
 * read the user's message ended without speaking, so its last words are posted now (even when
 * another queued message keeps the turn open); `failure`, a failure to tell the user, inside the open
 * turn or, with none open, as a turn of its own; `close`, how the turn ended, when it did.
 */
export type ChatStep = { state: ChatState; opened: boolean; fallback: boolean; failure: string | null; close: Close | null };

/** A chat with no turn open and no failure standing. */
export const QUIET: ChatState = { turn: null, failing: false };

export function step(state: ChatState, event: ChatEvent): ChatStep {
  const { turn } = state;
  switch (event.kind) {
    case "forwarded":
      return { ...held(state, forwarded(turn ?? NOT_OPEN, event.delivery)), opened: turn === null };
    case "dispatched":
      // why a fresh reading: the work turn reading this message owes it an answer of its own.
      return turn !== null && turn.queued.has(event.id) ? held(state, { queued: without(turn.queued, event.id), work: { kind: "reading", spoke: false } }) : unchanged(state);
    case "spoke":
      // why only while reading: a wake's reply while the user's message still waits in the queue doesn't answer it.
      return turn?.work.kind === "reading" ? held(state, { ...turn, work: { kind: "reading", spoke: true } }) : unchanged(state);
    case "undeliverable":
      return turn !== null && turn.queued.has(event.id) ? lost(state, { ...turn, queued: without(turn.queued, event.id) }, event.reason) : unchanged(state);
    case "read-ended":
      if (turn?.work.kind !== "reading") return otherEnded(state, event.how);
      // why failing: the turn's own failure stands for the streak, so a wake failing next adds none.
      if (event.how.kind === "failed") return lost({ ...state, failing: true }, { ...turn, work: { kind: "waiting" } }, event.how.message);
      return { ...closeIfDone({ ...state, failing: false }, { ...turn, work: { kind: "waiting" } }), fallback: !turn.work.spoke };
    case "other-ended":
      return otherEnded(state, event.how);
    case "stopped":
      return turn === null ? unchanged(state) : closed(state, { kind: "interrupted" });
    case "settled":
      if (turn === null) return unchanged(state);
      if (event.how.kind === "failed") return closed({ ...state, failing: true }, { kind: "failed", message: event.how.message });
      return { ...closed({ ...state, failing: false }, { kind: "completed" }), fallback: turn.work.kind === "reading" && !turn.work.spoke };
    default:
      return event satisfies never;
  }
}

/** What Stop takes back for the open turn: its messages still queued, and the work turn reading one, if one runs; a wake running ahead of them is left alone. */
export function stopping(turn: ChatTurn): { takeBack: readonly QueuedMessageId[]; stopWork: boolean } {
  return { takeBack: [...turn.queued], stopWork: turn.work.kind === "reading" };
}

/**
 * A turn of the work thread that didn't read the user's message ended. A completed one ends any
 * failing streak; the first failure of a streak is told, inside the open chat turn if one is open.
 */
function otherEnded(state: ChatState, how: WorkEnd): ChatStep {
  if (how.kind === "completed") return unchanged({ ...state, failing: false });
  return state.failing ? unchanged(state) : { ...unchanged({ ...state, failing: true }), failure: how.message };
}

/**
 * One of the user's messages won't be answered: its work turn failed, or bb gave up sending it.
 * With nothing else holding the turn, it closes as failed with that reason; otherwise the reason is
 * told inside it and it waits on for the rest.
 */
const lost = (state: ChatState, turn: ChatTurn, reason: string): ChatStep =>
  turn.queued.size === 0 && turn.work.kind === "waiting" ? closed(state, { kind: "failed", message: reason }) : { ...held(state, turn), failure: reason };

const NOT_OPEN: ChatTurn = { queued: new Set(), work: { kind: "waiting" } };

function forwarded(turn: ChatTurn, delivery: Extract<ChatEvent, { kind: "forwarded" }>["delivery"]): ChatTurn {
  return delivery.kind === "sent" ? { ...turn, work: { kind: "reading", spoke: false } } : { ...turn, queued: new Set([...turn.queued, delivery.id]) };
}

/** Closes the turn once nothing holds it: no message still queued, and no work turn reading one. */
const closeIfDone = (state: ChatState, turn: ChatTurn): ChatStep =>
  turn.queued.size === 0 && turn.work.kind === "waiting" ? closed(state, { kind: "completed" }) : held(state, turn);

const without = (queued: ReadonlySet<QueuedMessageId>, id: QueuedMessageId): ReadonlySet<QueuedMessageId> => new Set([...queued].filter((each) => each !== id));
const held = (state: ChatState, turn: ChatTurn): ChatStep => unchanged({ ...state, turn });
const closed = (state: ChatState, close: Close): ChatStep => ({ ...unchanged({ ...state, turn: null }), close });
const unchanged = (state: ChatState): ChatStep => ({ state, opened: false, fallback: false, failure: null, close: null });
