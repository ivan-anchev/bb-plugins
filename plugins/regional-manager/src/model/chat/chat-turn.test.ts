import assert from "node:assert/strict";
import { test } from "node:test";
import { queuedMessageIdSchema, step, type ChatEvent, type ChatStep, type ChatTurn, type QueuedMessageId } from "./chat-turn.ts";

const q1 = queuedMessageIdSchema.parse("qm_1");
const q2 = queuedMessageIdSchema.parse("qm_2");

const sent: ChatEvent = { kind: "forwarded", delivery: { kind: "sent" } };
const queued = (id: QueuedMessageId): ChatEvent => ({ kind: "forwarded", delivery: { kind: "queued", id } });
const dispatched = (id: QueuedMessageId): ChatEvent => ({ kind: "dispatched", id });
const spoke: ChatEvent = { kind: "spoke" };
const ended: ChatEvent = { kind: "work-ended", how: { kind: "completed" } };
const failed: ChatEvent = { kind: "work-ended", how: { kind: "failed", message: "Rate limited" } };
const stopped: ChatEvent = { kind: "stopped" };

const reading = (spoke: boolean, ...queuedIds: QueuedMessageId[]): ChatTurn => ({ queued: new Set(queuedIds), work: { kind: "reading", spoke } });
const waiting = (...queuedIds: QueuedMessageId[]): ChatTurn => ({ queued: new Set(queuedIds), work: { kind: "waiting" } });

/** Runs the events from no open turn, and returns every step. */
function run(...events: ChatEvent[]): ChatStep[] {
  const steps: ChatStep[] = [];
  let turn: ChatTurn | null = null;
  for (const event of events) {
    const next = step(turn, event);
    steps.push(next);
    turn = next.turn;
  }
  return steps;
}

const open = (turn: ChatTurn): ChatStep => ({ turn, opened: true, fallback: false, close: null });
const held = (turn: ChatTurn): ChatStep => ({ turn, opened: false, fallback: false, close: null });
const none: ChatStep = { turn: null, opened: false, fallback: false, close: null };
const completed = (fallback: boolean): ChatStep => ({ turn: null, opened: false, fallback, close: { kind: "completed" } });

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
    events: [queued(q1), ended],
    steps: [open(waiting(q1)), held(waiting(q1))],
  },
  {
    name: "a dispatch of a message the turn never forwarded changes nothing",
    events: [queued(q1), dispatched(q2)],
    steps: [open(waiting(q1)), held(waiting(q1))],
  },
  {
    name: "crew_reply while reading marks the turn spoken; the work turn's end then closes it with no fallback",
    events: [sent, spoke, ended],
    steps: [open(reading(false)), held(reading(true)), completed(false)],
  },
  {
    name: "a work turn that read the message and ends without speaking closes the turn with the fallback",
    events: [sent, ended],
    steps: [open(reading(false)), completed(true)],
  },
  {
    name: "a wake's crew_reply while the message still waits doesn't count as the answer",
    events: [queued(q1), spoke, dispatched(q1), ended],
    steps: [open(waiting(q1)), held(waiting(q1)), held(reading(false)), completed(true)],
  },
  {
    name: "a second message queued while the first is read keeps the turn open past the first's end, which still falls back",
    events: [sent, queued(q2), ended, dispatched(q2), spoke, ended],
    steps: [open(reading(false)), held(reading(false, q2)), { turn: waiting(q2), opened: false, fallback: true, close: null }, held(reading(false)), held(reading(true)), completed(false)],
  },
  {
    name: "a work turn that read the message and failed closes the turn as failed, with no fallback",
    events: [sent, failed],
    steps: [open(reading(false)), { turn: null, opened: false, fallback: false, close: { kind: "failed", message: "Rate limited" } }],
  },
  {
    name: "a wake that fails while the message waits leaves the turn open",
    events: [queued(q1), failed],
    steps: [open(waiting(q1)), held(waiting(q1))],
  },
  {
    name: "Stop closes the turn as interrupted",
    events: [sent, stopped],
    steps: [open(reading(false)), { turn: null, opened: false, fallback: false, close: { kind: "interrupted" } }],
  },
  {
    name: "with no turn open, a reply, a work turn's end and a Stop change nothing",
    events: [spoke, ended, failed, stopped, dispatched(q1)],
    steps: [none, none, none, none, none],
  },
];

for (const { name, events, steps } of table) {
  test(`step: ${name}`, () => assert.deepEqual(run(...events), steps));
}
