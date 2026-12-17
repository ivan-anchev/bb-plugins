import assert from "node:assert/strict";
import { test } from "node:test";
import { QUIET, queuedMessageIdSchema, step, stopping, type ChatEvent, type ChatState, type ChatStep, type QueuedMessageId, type WorkThread } from "./chat-turn.ts";

type Work = NonNullable<ChatState["turn"]>;
type Blocked = ChatState["blockedBy"];

const q1 = queuedMessageIdSchema.parse("qm_1");
const q2 = queuedMessageIdSchema.parse("qm_2");

const sent: ChatEvent = { kind: "forwarded", delivery: { kind: "sent" } };
const queued = (id: QueuedMessageId): ChatEvent => ({ kind: "forwarded", delivery: { kind: "queued", id } });
const behind: ChatEvent = { kind: "forwarded", delivery: { kind: "behind" } };
const asked: ChatEvent = { kind: "asked" };
const spoke: ChatEvent = { kind: "spoke" };
const stopped = (...left: QueuedMessageId[]): ChatEvent => ({ kind: "stopped", left: new Set(left) });
/** bb's read of the work thread on a signal: `left`, the chat's messages still queued; `completed`, the signal was a turn completing (thread.idle), else the tick. */
const work = (thread: WorkThread, { left = [], gaveUp = [], completed = false }: { left?: QueuedMessageId[]; gaveUp?: QueuedMessageId[]; completed?: boolean } = {}): ChatEvent => ({
  kind: "work",
  now: { left: new Set(left), gaveUp: gaveUp.map((id) => ({ id, reason: "The provider exited before the turn started" })), thread },
  signal: completed ? { kind: "idle" } : { kind: "tick" },
});
const running = (readEnded: boolean): WorkThread => ({ kind: "running", readEnded });
const idle: WorkThread = { kind: "idle" };
const failed = (request: string, ofRead: boolean, reason = "Rate limited"): WorkThread => ({ kind: "failed", request, ofRead, reason });

const reading = (spoke = false): Work => ({ kind: "reading", spoke });
const waiting: Work = { kind: "waiting" };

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

const chat = (turn: Work | null, { queued = [], blockedBy = null, failing = false }: { queued?: QueuedMessageId[]; blockedBy?: Blocked; failing?: boolean } = {}): ChatState => ({ turn, queued: new Set(queued), blockedBy, failing });
const shown = (state: ChatState, { opened = false, fallback = false, close = null, failure = null }: Partial<Omit<ChatStep, "state">> = {}): ChatStep => ({ state, opened, fallback, close, failure });
const completedClose = { kind: "completed" } as const;
const failedClose = (message = "Rate limited") => ({ kind: "failed", message }) as const;

const table: { name: string; events: ChatEvent[]; steps: ChatStep[] }[] = [
  {
    name: "a message sent at once opens the turn, reading",
    events: [sent],
    steps: [shown(chat(reading()), { opened: true })],
  },
  {
    name: "a message queued behind a wake opens the turn, waiting; once bb reads it gone from the queue, it is being read",
    events: [queued(q1), work(running(false))],
    steps: [shown(chat(waiting, { queued: [q1] }), { opened: true }), shown(chat(reading()))],
  },
  {
    name: "a message gone from the queue as a turn completes and nothing runs may only be claimed: it waits on until bb reads it sent",
    events: [queued(q1), work(idle, { completed: true }), work(running(false))],
    steps: [shown(chat(waiting, { queued: [q1] }), { opened: true }), shown(chat(waiting, { queued: [q1] })), shown(chat(reading()))],
  },
  {
    name: "the wake's end while the message waits in the queue leaves the turn open, with no fallback",
    events: [queued(q1), work(idle, { left: [q1], completed: true })],
    steps: [shown(chat(waiting, { queued: [q1] }), { opened: true }), shown(chat(waiting, { queued: [q1] }))],
  },
  {
    name: "a stale idle, read while the message's own turn runs, leaves the turn open and posts nothing",
    events: [sent, work(running(false), { completed: true })],
    steps: [shown(chat(reading()), { opened: true }), shown(chat(reading()))],
  },
  {
    name: "crew_reply while reading marks the turn spoken; the reading turn's end then closes it with no fallback",
    events: [sent, spoke, work(idle, { completed: true })],
    steps: [shown(chat(reading()), { opened: true }), shown(chat(reading(true))), shown(QUIET, { close: completedClose })],
  },
  {
    name: "the reading turn's end, while a wake already runs, closes the turn with the fallback when it didn't speak",
    events: [sent, work(running(true), { completed: true })],
    steps: [shown(chat(reading()), { opened: true }), shown(QUIET, { fallback: true, close: completedClose })],
  },
  {
    name: "a wake's crew_reply while the message still waits doesn't count as the answer",
    events: [queued(q1), spoke, work(running(false)), work(idle, { completed: true })],
    steps: [shown(chat(waiting, { queued: [q1] }), { opened: true }), shown(chat(waiting, { queued: [q1] })), shown(chat(reading())), shown(QUIET, { fallback: true, close: completedClose })],
  },
  {
    name: "two messages queued before either is read: the turn closes after the last one's work turn ends",
    events: [queued(q1), queued(q2), work(running(false), { left: [q2] }), work(idle, { left: [q2], completed: true }), work(running(false)), work(idle, { completed: true })],
    steps: [
      shown(chat(waiting, { queued: [q1] }), { opened: true }),
      shown(chat(waiting, { queued: [q1, q2] })),
      shown(chat(reading(), { queued: [q2] })),
      shown(chat(waiting, { queued: [q2] }), { fallback: true }),
      shown(chat(reading())),
      shown(QUIET, { fallback: true, close: completedClose }),
    ],
  },
  {
    name: "the reading turn failing closes the turn as failed with bb's reason and no fallback; read again, the standing failure changes nothing; a new failure with no turn open adds no row to the streak",
    events: [sent, work(failed("creq_1", true)), work(failed("creq_1", true)), work(failed("creq_2", false))],
    steps: [
      shown(chat(reading()), { opened: true }),
      shown(chat(null, { blockedBy: { request: "creq_1", read: true }, failing: true }), { close: failedClose() }),
      shown(chat(null, { blockedBy: { request: "creq_1", read: true }, failing: true })),
      shown(chat(null, { blockedBy: { request: "creq_1", read: true }, failing: true })),
    ],
  },
  {
    name: "a wake failing with the message queued closes the turn as failed, keeping the message queued; Continue's retry of the wake opens it waiting, and a standing failure keeps it open",
    events: [queued(q1), work(failed("creq_w", false, "Overloaded"), { left: [q1] }), behind, work(failed("creq_w", false, "Overloaded"), { left: [q1] }), work(running(false))],
    steps: [
      shown(chat(waiting, { queued: [q1] }), { opened: true }),
      shown(chat(null, { queued: [q1], blockedBy: { request: "creq_w", read: false }, failing: true }), { close: failedClose("Overloaded") }),
      shown(chat(waiting, { queued: [q1], blockedBy: { request: "creq_w", read: false }, failing: true }), { opened: true }),
      shown(chat(waiting, { queued: [q1], blockedBy: { request: "creq_w", read: false }, failing: true })),
      shown(chat(reading(), { failing: true })),
    ],
  },
  {
    name: "a message still queued after a failure closed the turn reopens it, Working, when bb sends it",
    events: [queued(q1), work(failed("creq_w", false), { left: [q1] }), work(running(false), { completed: true })],
    steps: [
      shown(chat(waiting, { queued: [q1] }), { opened: true }),
      shown(chat(null, { queued: [q1], blockedBy: { request: "creq_w", read: false }, failing: true }), { close: failedClose() }),
      shown(chat(reading()), { opened: true }),
    ],
  },
  {
    name: "the reading turn completing and then a wake failing, with nothing queued, closes the turn as completed and adds a failure row",
    events: [sent, work(failed("creq_w", false, "Overloaded"))],
    steps: [shown(chat(reading()), { opened: true }), shown(chat(null, { failing: true }), { fallback: true, close: completedClose, failure: "Overloaded" })],
  },
  {
    name: "a message bb gave up sending closes the turn as failed with bb's reason; with no turn open it is dropped",
    events: [queued(q1), work(running(false), { gaveUp: [q1] }), queued(q1), stopped(q1), work(running(false), { gaveUp: [q1] })],
    steps: [
      shown(chat(waiting, { queued: [q1] }), { opened: true }),
      shown(QUIET, { close: failedClose("The provider exited before the turn started") }),
      shown(chat(waiting, { queued: [q1] }), { opened: true }),
      shown(chat(null, { queued: [q1] }), { close: { kind: "interrupted" } }),
      shown(QUIET),
    ],
  },
  {
    name: "three failing wakes in a row show one failure row; a completed work turn ends the streak, and the next failure shows another",
    events: [work(failed("creq_1", false, "Overloaded")), work(failed("creq_2", false, "Overloaded")), work(failed("creq_3", false, "Overloaded")), work(running(false), { completed: true }), work(failed("creq_4", false, "Overloaded"))],
    steps: [
      shown(chat(null, { failing: true }), { failure: "Overloaded" }),
      shown(chat(null, { failing: true })),
      shown(chat(null, { failing: true })),
      shown(QUIET),
      shown(chat(null, { failing: true }), { failure: "Overloaded" }),
    ],
  },
  {
    name: "Stop closes the turn as interrupted, keeping what it couldn't take back, and no failure stands for Continue; a new message clears one too",
    events: [sent, work(failed("creq_1", true)), sent, stopped(q2), asked],
    steps: [
      shown(chat(reading()), { opened: true }),
      shown(chat(null, { blockedBy: { request: "creq_1", read: true }, failing: true }), { close: failedClose() }),
      shown(chat(reading(), { blockedBy: { request: "creq_1", read: true }, failing: true }), { opened: true }),
      shown(chat(null, { queued: [q2], failing: true }), { close: { kind: "interrupted" } }),
      shown(chat(null, { queued: [q2], failing: true })),
    ],
  },
  {
    name: "with no turn open, a reply and a Stop change nothing",
    events: [spoke, stopped()],
    steps: [shown(QUIET), shown(QUIET)],
  },
];

for (const { name, events, steps } of table) {
  test(`step: ${name}`, () => assert.deepEqual(run(...events), steps));
}

test("stopping: a message still queued behind a wake is taken back and the wake is left running; a work turn reading one is stopped", () => {
  assert.deepEqual(stopping(chat(waiting, { queued: [q1, q2] })), { takeBack: [q1, q2], stopWork: false });
  assert.deepEqual(stopping(chat(reading(), { queued: [q2] })), { takeBack: [q2], stopWork: true });
  assert.deepEqual(stopping(chat(reading(true))), { takeBack: [], stopWork: true });
});
