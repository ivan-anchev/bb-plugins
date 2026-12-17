import assert from "node:assert/strict";
import { test } from "node:test";
import { QUIET, queuedMessageIdSchema, step, stopping, type ChatEvent, type ChatState, type ChatStep, type ChatTurn, type QueuedMessageId } from "./chat-turn.ts";

const q1 = queuedMessageIdSchema.parse("qm_1");
const q2 = queuedMessageIdSchema.parse("qm_2");

const sent: ChatEvent = { kind: "forwarded", delivery: { kind: "sent" } };
const queued = (id: QueuedMessageId): ChatEvent => ({ kind: "forwarded", delivery: { kind: "queued", id } });
const dispatched = (id: QueuedMessageId): ChatEvent => ({ kind: "dispatched", id });
const spoke: ChatEvent = { kind: "spoke" };
const readEnded: ChatEvent = { kind: "read-ended", how: { kind: "completed" } };
const readFailed: ChatEvent = { kind: "read-ended", how: { kind: "failed", message: "Rate limited" } };
const wakeEnded: ChatEvent = { kind: "other-ended", how: { kind: "completed" } };
const wakeFailed: ChatEvent = { kind: "other-ended", how: { kind: "failed", message: "Overloaded" } };
const stopped: ChatEvent = { kind: "stopped" };
const settled: ChatEvent = { kind: "settled", how: { kind: "completed" } };
const settledFailed: ChatEvent = { kind: "settled", how: { kind: "failed", message: "Rate limited" } };
const undeliverable = (id: QueuedMessageId): ChatEvent => ({ kind: "undeliverable", id, reason: "The provider exited before the turn started" });

const reading = (spoke: boolean, ...queuedIds: QueuedMessageId[]): ChatTurn => ({ queued: new Set(queuedIds), work: { kind: "reading", spoke } });
const waiting = (...queuedIds: QueuedMessageId[]): ChatTurn => ({ queued: new Set(queuedIds), work: { kind: "waiting" } });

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

const shown = (turn: ChatTurn | null, failing = false) => ({ turn, failing });
const open = (turn: ChatTurn): ChatStep => ({ state: shown(turn), opened: true, fallback: false, failure: null, close: null });
const held = (turn: ChatTurn, failing = false): ChatStep => ({ state: shown(turn, failing), opened: false, fallback: false, failure: null, close: null });
const none: ChatStep = { state: QUIET, opened: false, fallback: false, failure: null, close: null };
const completed = (fallback: boolean): ChatStep => ({ state: QUIET, opened: false, fallback, failure: null, close: { kind: "completed" } });
const failedClose = (message: string, failing: boolean): ChatStep => ({ state: shown(null, failing), opened: false, fallback: false, failure: null, close: { kind: "failed", message } });
const failureRow: ChatStep = { state: shown(null, true), opened: false, fallback: false, failure: "Overloaded", close: null };
const stillFailing: ChatStep = { ...failureRow, failure: null };

const table: { name: string; events: ChatEvent[]; steps: ChatStep[] }[] = [
  {
    name: "a message sent at once opens the turn, reading",
    events: [sent],
    steps: [open(reading(false))],
  },
  {
    name: "a message queued behind a wake opens the turn, waiting; its dispatch starts the reading",
    events: [queued(q1), dispatched(q1)],
    steps: [open(waiting(q1)), held(reading(false))],
  },
  {
    name: "the wake's end while the message waits in the queue leaves the turn open, with no fallback",
    events: [queued(q1), wakeEnded],
    steps: [open(waiting(q1)), held(waiting(q1))],
  },
  {
    name: "a stale idle, a wake's end announced after the message was sent, leaves the turn open and posts nothing",
    events: [sent, wakeEnded],
    steps: [open(reading(false)), held(reading(false))],
  },
  {
    name: "a dispatch of a message the turn never forwarded changes nothing",
    events: [queued(q1), dispatched(q2)],
    steps: [open(waiting(q1)), held(waiting(q1))],
  },
  {
    name: "crew_reply while reading marks the turn spoken; the work turn's end then closes it with no fallback",
    events: [sent, spoke, readEnded],
    steps: [open(reading(false)), held(reading(true)), completed(false)],
  },
  {
    name: "a work turn that read the message and ends without speaking closes the turn with the fallback",
    events: [sent, readEnded],
    steps: [open(reading(false)), completed(true)],
  },
  {
    name: "a wake's crew_reply while the message still waits doesn't count as the answer",
    events: [queued(q1), spoke, dispatched(q1), readEnded],
    steps: [open(waiting(q1)), held(waiting(q1)), held(reading(false)), completed(true)],
  },
  {
    name: "two messages queued before either is read: the turn closes after the last one's work turn ends",
    events: [queued(q1), queued(q2), spoke, wakeEnded, dispatched(q1), readEnded, dispatched(q2), readEnded],
    steps: [open(waiting(q1)), held(waiting(q1, q2)), held(waiting(q1, q2)), held(waiting(q1, q2)), held(reading(false, q2)), { ...held(waiting(q2)), fallback: true }, held(reading(false)), completed(true)],
  },
  {
    name: "a second message queued while the first is read keeps the turn open past the first's end, which still falls back",
    events: [sent, queued(q2), readEnded, dispatched(q2), spoke, readEnded],
    steps: [open(reading(false)), held(reading(false, q2)), { ...held(waiting(q2)), fallback: true }, held(reading(false)), held(reading(true)), completed(false)],
  },
  {
    name: "a work turn that read the message and failed closes the turn as failed, with no fallback, and its failure stands for the streak",
    events: [sent, readFailed, wakeFailed],
    steps: [open(reading(false)), failedClose("Rate limited", true), stillFailing],
  },
  {
    name: "the first message's work turn failing while a second waits tells the failure inside the turn, which waits on, and closes after the second's turn",
    events: [queued(q1), queued(q2), dispatched(q1), readFailed, dispatched(q2), readEnded],
    steps: [open(waiting(q1)), held(waiting(q1, q2)), held(reading(false, q2)), { ...held(waiting(q2), true), failure: "Rate limited" }, held(reading(false), true), completed(true)],
  },
  {
    name: "a wake that fails while the message waits tells the failure inside the turn, once for the streak, and the turn waits on",
    events: [queued(q1), wakeFailed, wakeFailed, wakeFailed, dispatched(q1), readEnded],
    steps: [open(waiting(q1)), { ...held(waiting(q1), true), failure: "Overloaded" }, held(waiting(q1), true), held(waiting(q1), true), held(reading(false), true), completed(true)],
  },
  {
    name: "a message bb gave up sending: alone it closes the turn as failed with bb's reason; beside another, the reason is told and the turn waits on",
    events: [queued(q1), undeliverable(q1), queued(q1), queued(q2), undeliverable(q1), undeliverable(q1)],
    steps: [
      open(waiting(q1)),
      failedClose("The provider exited before the turn started", false),
      open(waiting(q1)),
      held(waiting(q1, q2)),
      { ...held(waiting(q2)), failure: "The provider exited before the turn started" },
      held(waiting(q2)),
    ],
  },
  {
    name: "three failing wakes in a row show one failure row; a completed work turn ends the streak, and the next failure shows another",
    events: [wakeFailed, wakeFailed, wakeFailed, wakeEnded, wakeFailed],
    steps: [failureRow, stillFailing, stillFailing, none, failureRow],
  },
  {
    name: "a message's own completed work turn ends a failing streak too",
    events: [wakeFailed, sent, readEnded],
    steps: [failureRow, { ...open(reading(false)), state: shown(reading(false), true) }, completed(true)],
  },
  {
    name: "Stop closes the turn as interrupted",
    events: [sent, stopped],
    steps: [open(reading(false)), { state: QUIET, opened: false, fallback: false, failure: null, close: { kind: "interrupted" } }],
  },
  {
    name: "the backstop closes a turn bb reads settled: with the fallback when it was reading and silent, without while its message waited",
    events: [sent, settled, queued(q1), settled, sent, spoke, settled],
    steps: [open(reading(false)), completed(true), open(waiting(q1)), completed(false), open(reading(false)), held(reading(true)), completed(false)],
  },
  {
    name: "the backstop closes a turn bb reads failed as failed, with the work turn's reason",
    events: [sent, settledFailed],
    steps: [open(reading(false)), failedClose("Rate limited", true)],
  },
  {
    name: "with no turn open, a reply, a turn's end, a Stop, a dispatch, a lost message and the backstop change nothing",
    events: [spoke, readEnded, wakeEnded, stopped, dispatched(q1), undeliverable(q1), settled],
    steps: [none, none, none, none, none, none, none],
  },
];

for (const { name, events, steps } of table) {
  test(`step: ${name}`, () => assert.deepEqual(run(...events), steps));
}

test("stopping: a message still queued behind a wake is taken back and the wake is left running; a work turn reading one is stopped", () => {
  assert.deepEqual(stopping(waiting(q1, q2)), { takeBack: [q1, q2], stopWork: false });
  assert.deepEqual(stopping(reading(false, q2)), { takeBack: [q2], stopWork: true });
  assert.deepEqual(stopping(reading(true)), { takeBack: [], stopWork: true });
});
