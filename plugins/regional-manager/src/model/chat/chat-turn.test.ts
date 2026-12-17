import assert from "node:assert/strict";
import { test } from "node:test";
import type { Written } from "./note.ts";
import { QUIET, queuedMessageIdSchema, step, stopping, type ChatEvent, type ChatState, type ChatStep, type QueuedMessageId, type TurnEnd, type Row, type WorkThread } from "./chat-turn.ts";

type Blocked = ChatState["blockedBy"];

const q1 = queuedMessageIdSchema.parse("qm_1");
const q2 = queuedMessageIdSchema.parse("qm_2");
const qr = queuedMessageIdSchema.parse("qm_r");

/** The user's message, recorded by bb as the request at `seq`. */
const sent = (seq: number): ChatEvent => ({ kind: "forwarded", delivery: { kind: "sent", after: seq - 1 } });
/** The user's message, queued while the work thread's latest event was `after`. */
const queued = (id: QueuedMessageId, after = 3): ChatEvent => ({ kind: "forwarded", delivery: { kind: "queued", id, row: message(after) } });
const ahead: ChatEvent = { kind: "forwarded", delivery: { kind: "ahead" } };
const asked: ChatEvent = { kind: "asked" };
const dispatched = (id: QueuedMessageId): ChatEvent => ({ kind: "dispatched", id });
const cancelled = (id: QueuedMessageId): ChatEvent => ({ kind: "cancelled", id });
const spoke = (...requests: number[]): ChatEvent => ({ kind: "spoke", requests });
/** crew_reply refused `written` in the work turn that read the requests at `requests`. */
const tried = (written: Written, ...requests: number[]): ChatEvent => ({ kind: "tried", requests, written });
const LONG: Written = { summary: "a".repeat(200), visual: null, details: "## Why\nBecause." };
const LIST: Written = { summary: "- one\n- two", visual: null, details: null };
const stopped = (...left: QueuedMessageId[]): ChatEvent => ({ kind: "stopped", left: new Set(left) });
const cardShown: ChatEvent = { kind: "card-shown" };
const cardSettled: ChatEvent = { kind: "card-settled" };
/** bb's read of the work thread: the user's requests after the floor, each with how its work turn ended and that end's seq (the next one, unless given), and the rows the chat waits on that bb gave up. */
const work = (thread: WorkThread, { requests = [], gaveUp = [] }: { requests?: [number, TurnEnd["kind"] | null, number?][]; gaveUp?: QueuedMessageId[] } = {}): ChatEvent => ({
  kind: "work",
  now: { gaveUp: gaveUp.map((id) => ({ id, reason: "The provider exited before the turn started" })), requests: requests.map(([seq, kind, end = seq + 1]) => ({ seq, end: kind === null ? null : { seq: end, kind } })), thread },
});
const running: WorkThread = { kind: "running" };
const idle: WorkThread = { kind: "idle" };
const failed = (id: string, ofRead: boolean, reason = "Rate limited"): WorkThread => ({ kind: "failed", request: { id, ofRead }, reason });

const message = (after: number): Row => ({ kind: "message", after });
const wake: Row = { kind: "wake" };

/** Runs the events from a quiet chat, and returns every step. */
function run(...events: ChatEvent[]): ChatStep[] {
  const steps: ChatStep[] = [];
  let state: ChatState = QUIET;
  for (const event of events) {
    const next = step(state, event);
    steps.push(next);
    state = next.state;
  }
  return steps;
}

type Shape = { open?: boolean; queued?: [QueuedMessageId, Row][]; floor?: number | null; answered?: number[]; tried?: [number, Written][]; read?: boolean; retried?: string[]; blockedBy?: Blocked; failing?: boolean; refused?: ChatState["refused"]; card?: ChatState["card"] };
const chat = ({ open = false, queued = [], floor = null, answered = [], tried = [], read = false, retried = [], blockedBy = null, failing = false, refused = null, card = null }: Shape = {}): ChatState => ({
  open,
  queued: new Map(queued),
  floor,
  answered: new Set(answered),
  tried: new Map(tried),
  read,
  retried: new Set(retried),
  blockedBy,
  failing,
  refused,
  card,
});
const shown = (state: ChatState, { opened = false, fallbacks = [], close = null, failure = null }: Partial<Omit<ChatStep, "state">> = {}): ChatStep => ({ state, opened, fallbacks, close, failure });
const completedClose = { kind: "completed" } as const;
const interruptedClose = { kind: "interrupted" } as const;
const failedClose = (message = "Rate limited") => ({ kind: "failed", message }) as const;

const R7 = { reason: "Model x is not available" };
const R8 = { reason: "Model y is not available" };
const refused = (refusal: typeof R7): ChatEvent => ({ kind: "refused", ...refusal });

const table: { name: string; events: ChatEvent[]; steps: ChatStep[] }[] = [
  {
    name: "a message bb refused while the turn is open ends that turn failed with bb's reason once the rest is answered, and is kept, so Continue says to send it again",
    events: [sent(5), refused(R7), asked, spoke(5), work(idle, { requests: [[5, "completed"]] })],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, refused: R7 })),
      shown(chat({ open: true, floor: 4, refused: R7 })),
      shown(chat({ open: true, floor: 4, answered: [5], refused: R7 })),
      shown(chat({ refused: R7 }), { close: failedClose(R7.reason) }),
    ],
  },
  {
    name: "a second refusal in the open turn keeps the first; a refusal with no turn open is kept for Continue; a new message after drops it",
    events: [sent(5), refused(R7), refused(R8), stopped(), refused(R8), asked],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, refused: R7 })),
      shown(chat({ open: true, floor: 4, refused: R7 })),
      shown(chat(), { close: interruptedClose }),
      shown(chat({ refused: R8 })),
      shown(chat()),
    ],
  },
  {
    name: "a message sent at once opens the turn, its request the first after the floor",
    events: [sent(5)],
    steps: [shown(chat({ open: true, floor: 4 }), { opened: true })],
  },
  {
    name: "a message queued behind a wake opens the turn, waiting; once bb says it sent it, its request is looked for after the queue's bound",
    events: [queued(q1), dispatched(q1)],
    steps: [shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }), shown(chat({ open: true, floor: 3 }))],
  },
  {
    name: "the wake's end while the message waits, or bb hides it as it claims it, leaves the turn open, with no fallback",
    events: [queued(q1), work(idle), work(idle)],
    steps: [shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }), shown(chat({ open: true, queued: [[q1, message(3)]] })), shown(chat({ open: true, queued: [[q1, message(3)]] }))],
  },
  {
    name: "a stale idle, read while the message's own turn runs, leaves the turn open and posts nothing",
    events: [sent(5), work(running, { requests: [[5, null]] })],
    steps: [shown(chat({ open: true, floor: 4 }), { opened: true }), shown(chat({ open: true, floor: 4 }))],
  },
  {
    name: "crew_reply for the message's request, then that turn's end, closes the turn with no fallback",
    events: [sent(5), spoke(5), work(idle, { requests: [[5, "completed"]] })],
    steps: [shown(chat({ open: true, floor: 4 }), { opened: true }), shown(chat({ open: true, floor: 4, answered: [5] })), shown(chat(), { close: completedClose })],
  },
  {
    name: "a reply refused in the turn that read the message is its fallback once that turn ends with none accepted; the latest refused one wins",
    events: [sent(5), tried(LIST, 5), tried(LONG, 5), work(idle, { requests: [[5, "completed"]] })],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, tried: [[5, LIST]] })),
      shown(chat({ open: true, floor: 4, tried: [[5, LONG]] })),
      shown(chat(), { fallbacks: [{ request: 5, end: 6, tried: LONG }], close: completedClose }),
    ],
  },
  {
    name: "a refused reply followed by an accepted one leaves no fallback",
    events: [sent(5), tried(LONG, 5), spoke(5), work(idle, { requests: [[5, "completed"]] })],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, tried: [[5, LONG]] })),
      shown(chat({ open: true, floor: 4, answered: [5], tried: [[5, LONG]] })),
      shown(chat(), { close: completedClose }),
    ],
  },
  {
    name: "a wake's refused reply with nothing of the user's open is kept for none of their requests: the next message's fallback is its own words",
    events: [tried(LONG, 2), sent(5), work(idle, { requests: [[5, "completed"]] })],
    steps: [shown(chat()), shown(chat({ open: true, floor: 4 }), { opened: true }), shown(chat(), { fallbacks: [{ request: 5, end: 6, tried: null }], close: completedClose })],
  },
  {
    name: "the reading turn's end, while a wake already runs, closes the turn with the fallback when it didn't speak",
    events: [sent(5), work(running, { requests: [[5, "completed"]] })],
    steps: [shown(chat({ open: true, floor: 4 }), { opened: true }), shown(chat(), { fallbacks: [{ request: 5, end: 6, tried: null }], close: completedClose })],
  },
  {
    name: "a wake's crew_reply while the message still waits answers the wake's request, not the message",
    events: [queued(q1), spoke(2), dispatched(q1), work(idle, { requests: [[6, "completed"]] })],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ open: true, queued: [[q1, message(3)]], answered: [2] })),
      shown(chat({ open: true, floor: 3, answered: [2] })),
      shown(chat({ answered: [2] }), { fallbacks: [{ request: 6, end: 7, tried: null }], close: completedClose }),
    ],
  },
  {
    name: "a reply before the chat heard its message was sent still answers it: no fallback",
    events: [queued(q1), spoke(6), dispatched(q1), work(idle, { requests: [[6, "completed"]] })],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ open: true, queued: [[q1, message(3)]], answered: [6] })),
      shown(chat({ open: true, floor: 3, answered: [6] })),
      shown(chat(), { close: completedClose }),
    ],
  },
  {
    name: "a wake's reply after bb steered the queued message into the wake's turn answers that message too: no fallback",
    events: [queued(q1), dispatched(q1), spoke(2, 6), work(idle, { requests: [[6, "completed"]] })],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ open: true, floor: 3 })),
      shown(chat({ open: true, floor: 3, answered: [2, 6] })),
      shown(chat({ answered: [2] }), { close: completedClose }),
    ],
  },
  {
    name: "two messages queued before either is read: each ended turn's words in order, and the turn closes after the last; the second's bound rises past the first's request",
    events: [queued(q1), queued(q2), dispatched(q1), work(idle, { requests: [[6, "completed"]] }), dispatched(q2), work(idle, { requests: [[8, "completed"]] })],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ open: true, queued: [[q1, message(3)], [q2, message(3)]] })),
      shown(chat({ open: true, queued: [[q2, message(3)]], floor: 3 })),
      shown(chat({ open: true, queued: [[q2, message(6)]], read: true }), { fallbacks: [{ request: 6, end: 7, tried: null }] }),
      shown(chat({ open: true, floor: 6, read: true })),
      shown(chat(), { fallbacks: [{ request: 8, end: 9, tried: null }], close: completedClose }),
    ],
  },
  {
    name: "a first message's turn ended with no reply and the second's still running: the first's words now, the turn open on the second",
    events: [sent(5), queued(q2), dispatched(q2), work(running, { requests: [[5, "completed"], [8, null]] }), work(idle, { requests: [[8, "completed"]] })],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, queued: [[q2, message(3)]] })),
      shown(chat({ open: true, floor: 4 })),
      shown(chat({ open: true, floor: 5, read: true }), { fallbacks: [{ request: 5, end: 6, tried: null }] }),
      shown(chat(), { fallbacks: [{ request: 8, end: 9, tried: null }], close: completedClose }),
    ],
  },
  {
    name: "two messages whose requests one work turn read, as bb steered the second into it, ending with no reply: its words once, for the first",
    events: [sent(5), queued(q2), dispatched(q2), work(idle, { requests: [[5, "completed", 9], [7, "completed", 9]] })],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, queued: [[q2, message(3)]] })),
      shown(chat({ open: true, floor: 4 })),
      shown(chat(), { fallbacks: [{ request: 5, end: 9, tried: null }], close: completedClose }),
    ],
  },
  {
    name: "a message the user removes from the queue, with nothing else of theirs waiting or read, ends the turn stopped, posting nothing",
    events: [queued(q1), cancelled(q1), work(running)],
    steps: [shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }), shown(chat({ open: true })), shown(chat(), { close: interruptedClose })],
  },
  {
    name: "the reading turn failing closes the turn as failed with bb's reason and no fallback; read again, the standing failure changes nothing; a new failure with no turn open adds no row to the streak",
    events: [sent(5), work(failed("creq_5", true), { requests: [[5, "failed"]] }), work(failed("creq_5", true)), work(failed("creq_7", false))],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ retried: ["creq_5"], blockedBy: { request: "creq_5", read: true }, failing: true }), { close: failedClose() }),
      shown(chat({ retried: ["creq_5"], blockedBy: { request: "creq_5", read: true }, failing: true })),
      shown(chat({ retried: ["creq_5"], blockedBy: { request: "creq_5", read: true }, failing: true })),
    ],
  },
  {
    name: "a wake failing with the message queued closes the turn as failed, keeping the message queued; Continue's retry of the wake opens it waiting, a standing failure keeps it open, and bb sending the message reads it",
    events: [queued(q1), work(failed("creq_w", false, "Overloaded")), ahead, work(failed("creq_w", false, "Overloaded")), dispatched(q1), work(running, { requests: [[9, null]] })],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ queued: [[q1, message(3)]], blockedBy: { request: "creq_w", read: false }, failing: true }), { close: failedClose("Overloaded") }),
      shown(chat({ open: true, queued: [[q1, message(3)]], blockedBy: { request: "creq_w", read: false }, failing: true }), { opened: true }),
      shown(chat({ open: true, queued: [[q1, message(3)]], blockedBy: { request: "creq_w", read: false }, failing: true })),
      shown(chat({ open: true, floor: 3, blockedBy: { request: "creq_w", read: false }, failing: true })),
      shown(chat({ open: true, floor: 3, failing: true })),
    ],
  },
  {
    name: "a message still queued after a failure closed the turn reopens it, Working, when bb sends it",
    events: [queued(q1), work(failed("creq_w", false)), dispatched(q1)],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ queued: [[q1, message(3)]], blockedBy: { request: "creq_w", read: false }, failing: true }), { close: failedClose() }),
      shown(chat({ open: true, floor: 3, blockedBy: { request: "creq_w", read: false }, failing: true }), { opened: true }),
    ],
  },
  {
    name: "Continue's retry of a wake that bb queues and then gives up on closes the turn as failed with bb's reason",
    events: [queued(q1), work(failed("creq_w", false, "Overloaded")), { kind: "forwarded", delivery: { kind: "queued", id: qr, row: wake } }, work(failed("creq_w", false, "Overloaded"), { gaveUp: [qr] })],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ queued: [[q1, message(3)]], blockedBy: { request: "creq_w", read: false }, failing: true }), { close: failedClose("Overloaded") }),
      shown(chat({ open: true, queued: [[q1, message(3)], [qr, wake]], blockedBy: { request: "creq_w", read: false }, failing: true }), { opened: true }),
      shown(chat({ queued: [[q1, message(3)]], blockedBy: { request: "creq_w", read: false }, failing: true }), { close: failedClose("The provider exited before the turn started") }),
    ],
  },
  {
    name: "bb sending a wake's retry the chat waits on only takes it off what the chat waits on",
    events: [{ kind: "forwarded", delivery: { kind: "queued", id: qr, row: wake } }, dispatched(qr)],
    steps: [shown(chat({ open: true, queued: [[qr, wake]] }), { opened: true }), shown(chat({ open: true }))],
  },
  {
    name: "the reading turn completing and then a wake failing, with nothing queued, closes the turn as completed and adds a failure row",
    events: [sent(5), work(failed("creq_w", false, "Overloaded"), { requests: [[5, "completed"]] })],
    steps: [shown(chat({ open: true, floor: 4 }), { opened: true }), shown(chat({ failing: true }), { fallbacks: [{ request: 5, end: 6, tried: null }], close: completedClose, failure: "Overloaded" })],
  },
  {
    name: "a message bb gave up sending closes the turn as failed with bb's reason; with no turn open it is dropped",
    events: [queued(q1), work(running, { gaveUp: [q1] }), queued(q1), stopped(q1), work(running, { gaveUp: [q1] })],
    steps: [
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat(), { close: failedClose("The provider exited before the turn started") }),
      shown(chat({ open: true, queued: [[q1, message(3)]] }), { opened: true }),
      shown(chat({ queued: [[q1, message(3)]] }), { close: interruptedClose }),
      shown(chat()),
    ],
  },
  {
    name: "three failing wakes in a row show one failure row; a completed work turn ends the streak, and the next failure shows another",
    events: [work(failed("creq_1", false, "Overloaded")), work(failed("creq_2", false, "Overloaded")), work(failed("creq_3", false, "Overloaded")), work(idle), work(failed("creq_4", false, "Overloaded"))],
    steps: [
      shown(chat({ failing: true }), { failure: "Overloaded" }),
      shown(chat({ failing: true })),
      shown(chat({ failing: true })),
      shown(chat()),
      shown(chat({ failing: true }), { failure: "Overloaded" }),
    ],
  },
  {
    name: "a wake failing in a quiet chat, its request unread, shows one failure row",
    events: [work({ kind: "failed", request: null, reason: "Overloaded" }), work({ kind: "failed", request: null, reason: "Overloaded" })],
    steps: [shown(chat({ failing: true }), { failure: "Overloaded" }), shown(chat({ failing: true }))],
  },
  {
    name: "Stop closes the turn as interrupted, keeping what it couldn't take back, and no failure stands for Continue; a new message clears one too",
    events: [sent(5), work(failed("creq_5", true), { requests: [[5, "failed"]] }), sent(7), stopped(q2), asked],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ retried: ["creq_5"], blockedBy: { request: "creq_5", read: true }, failing: true }), { close: failedClose() }),
      shown(chat({ open: true, floor: 6, retried: ["creq_5"], blockedBy: { request: "creq_5", read: true }, failing: true }), { opened: true }),
      shown(chat({ retried: ["creq_5"], failing: true }), { close: interruptedClose }),
      shown(chat({ retried: ["creq_5"], failing: true })),
    ],
  },
  {
    name: "a card on a quiet chat opens a turn of its own, which closes completed as the card settles",
    events: [cardShown, cardSettled],
    steps: [shown(chat({ open: true, card: { held: null } }), { opened: true }), shown(QUIET, { close: completedClose })],
  },
  {
    name: "a card asked in the work turn reading the user's message holds the chat's turn open past that turn's end, its words posted; the card's settle closes it",
    events: [sent(5), cardShown, work(idle, { requests: [[5, "completed"]] }), cardSettled],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, card: { held: null } })),
      shown(chat({ open: true, read: true, card: { held: null } }), { fallbacks: [{ request: 5, end: 6, tried: null }] }),
      shown(QUIET, { close: completedClose }),
    ],
  },
  {
    name: "a card that settles while the user's message is still read leaves the turn open for it",
    events: [sent(5), cardShown, cardSettled, work(idle, { requests: [[5, "completed"]] })],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, card: { held: null } })),
      shown(chat({ open: true, floor: 4 })),
      shown(QUIET, { fallbacks: [{ request: 5, end: 6, tried: null }], close: completedClose }),
    ],
  },
  {
    name: "a wake's end with a card waiting in a turn of its own leaves the turn to the card, which closes it completed",
    events: [cardShown, spoke(7), work(idle), cardSettled],
    steps: [
      shown(chat({ open: true, card: { held: null } }), { opened: true }),
      shown(chat({ open: true, answered: [7], card: { held: null } })),
      shown(chat({ open: true, answered: [7], card: { held: null } })),
      shown(chat({ answered: [7] }), { close: completedClose }),
    ],
  },
  {
    name: "Stop under a card holds its interrupted close until the card, which bb rejects, settles",
    events: [cardShown, stopped(), cardSettled],
    steps: [shown(chat({ open: true, card: { held: null } }), { opened: true }), shown(chat({ open: true, card: { held: interruptedClose } })), shown(QUIET, { close: interruptedClose })],
  },
  {
    name: "a failure the card held back stays the close, whatever closes after it",
    events: [sent(5), cardShown, work(failed("creq_5", true), { requests: [[5, "failed"]] }), stopped(), cardSettled],
    steps: [
      shown(chat({ open: true, floor: 4 }), { opened: true }),
      shown(chat({ open: true, floor: 4, card: { held: null } })),
      shown(chat({ open: true, retried: ["creq_5"], blockedBy: { request: "creq_5", read: true }, failing: true, card: { held: failedClose() } })),
      shown(chat({ open: true, retried: ["creq_5"], failing: true, card: { held: failedClose() } })),
      shown(chat({ retried: ["creq_5"], failing: true }), { close: failedClose() }),
    ],
  },
  {
    name: "a card's settle with no card shown, as after a reload, changes nothing",
    events: [cardSettled],
    steps: [shown(QUIET)],
  },
  {
    name: "with no turn open, a reply and a Stop change nothing",
    events: [spoke(3), stopped()],
    steps: [shown(QUIET), shown(QUIET)],
  },
];

for (const { name, events, steps } of table) {
  test(`step: ${name}`, () => assert.deepEqual(run(...events), steps));
}

test("stopping: the user's messages still queued are taken back and a wake's retry is left; the work thread is stopped only while a request of theirs is unaccounted", () => {
  assert.deepEqual(stopping(chat({ open: true, queued: [[q1, message(3)], [q2, message(3)], [qr, wake]] })), { takeBack: [q1, q2], stopWork: false });
  assert.deepEqual(stopping(chat({ open: true, floor: 4, queued: [[q2, message(3)]] })), { takeBack: [q2], stopWork: true });
  assert.deepEqual(stopping(chat({ open: true, floor: 4, answered: [5] })), { takeBack: [], stopWork: true });
});
