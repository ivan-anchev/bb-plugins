// A chat turn: the one open turn of a manager's chat, from the user's message until the manager's
// work turn that read it ends. Pure: the relay feeds it what bb reports and carries out what it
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

export type ChatEvent =
  /** The user's message reached the work thread: it ran at once, or it waits in its queue. */
  | { kind: "forwarded"; delivery: { kind: "sent" } | { kind: "queued"; id: QueuedMessageId } }
  /** A message bb had queued left the queue: the work thread's next turn reads it. */
  | { kind: "dispatched"; id: QueuedMessageId }
  /** The manager answered with crew_reply, or ended its turn on purpose with crew_end_turn. */
  | { kind: "spoke" }
  /** The work thread's turn ended, as bb reports it idle or failed. */
  | { kind: "work-ended"; how: { kind: "completed" } | { kind: "failed"; message: string } }
  /** The user pressed Stop in the chat. */
  | { kind: "stopped" };

/** How the chat turn ends. */
export type Close = { kind: "completed" } | { kind: "failed"; message: string } | { kind: "interrupted" };

/**
 * One step: the next turn (null: none open); `opened`, this step opened it; `fallback`, a work turn
 * that read the user's message ended without speaking, so its last words are posted now (even when
 * another queued message keeps the turn open); `close`, how the turn ended, when it did.
 */
export type ChatStep = { turn: ChatTurn | null; opened: boolean; fallback: boolean; close: Close | null };

const NOT_OPEN: ChatTurn = { queued: new Set(), work: { kind: "waiting" } };

export function step(turn: ChatTurn | null, event: ChatEvent): ChatStep {
  switch (event.kind) {
    case "forwarded":
      return { ...held(forwarded(turn ?? NOT_OPEN, event.delivery)), opened: turn === null };
    case "dispatched":
      // why a fresh reading: the work turn reading this message owes it an answer of its own.
      return turn !== null && turn.queued.has(event.id) ? held({ queued: without(turn.queued, event.id), work: { kind: "reading", spoke: false } }) : unchanged(turn);
    case "spoke":
      // why only while reading: a wake's reply while the user's message still waits in the queue doesn't answer it.
      return turn?.work.kind === "reading" ? held({ ...turn, work: { kind: "reading", spoke: true } }) : unchanged(turn);
    case "work-ended":
      if (turn?.work.kind !== "reading") return unchanged(turn);
      if (event.how.kind === "failed") return closed({ kind: "failed", message: event.how.message });
      return { ...closeIfDone({ ...turn, work: { kind: "waiting" } }), fallback: !turn.work.spoke };
    case "stopped":
      return turn === null ? unchanged(turn) : closed({ kind: "interrupted" });
    default:
      return event satisfies never;
  }
}

function forwarded(turn: ChatTurn, delivery: Extract<ChatEvent, { kind: "forwarded" }>["delivery"]): ChatTurn {
  return delivery.kind === "sent" ? { ...turn, work: { kind: "reading", spoke: false } } : { ...turn, queued: new Set([...turn.queued, delivery.id]) };
}

/** Closes the turn once nothing holds it: no message still queued, and no work turn reading one. */
const closeIfDone = (turn: ChatTurn): ChatStep => (turn.queued.size === 0 && turn.work.kind === "waiting" ? closed({ kind: "completed" }) : held(turn));

const without = (queued: ReadonlySet<QueuedMessageId>, id: QueuedMessageId): ReadonlySet<QueuedMessageId> => new Set([...queued].filter((each) => each !== id));
const held = (turn: ChatTurn): ChatStep => ({ turn, opened: false, fallback: false, close: null });
const closed = (close: Close): ChatStep => ({ turn: null, opened: false, fallback: false, close });
const unchanged = (turn: ChatTurn | null): ChatStep => ({ turn, opened: false, fallback: false, close: null });
