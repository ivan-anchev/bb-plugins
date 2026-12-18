import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { issueIdSchema } from "../issue/issue.ts";
import { coordinatorIdSchema } from "../role.ts";
import { rows } from "./news/batch.ts";
import { due, underAnswer } from "./news/delivery.ts";
import { noteIdSchema, type News } from "./note.ts";

// The user's own manager, thr_yy5n7jt7zj, as if it had had its chat: its recorded timeline from
// 2026-11-23 to sequence 38,582, replayed through the chat's delivery rule (due) and its rows. The
// fixture holds no words: each turn's time, who started it, a label and the issue its message is
// about, written by `node scripts/chat-noise.ts thr_yy5n7jt7zj --since 2026-11-23 --to-seq 38582 --timeline`
// (scripts/chat-noise/timeline.ts says how it labels). The reader is the most pessimistic one: the
// user reads the chat only as they write to it.
//
// Expected, from the chat-noise design (package A's labels, rechecked by its judge), with news riding
// under the answer that ends the user's turn (BBP-305): 148 unprompted messages become 84, 70 of
// them pushes and 14 delivered as the user writes, and 19 more user turns carry 28 updates under
// their answer instead of a message after it: per active hour, p90 2 and max 4, against the
// design's p90 ≤ 2 and max ≤ 5. 19 batches, in a message of their own or under an answer, hold more
// than one update, 64 updates in all, which fold into 51 rows (median 2 a batch, p90 4, max 6).
// Nothing the user must act on, and no answer, ever waits.

const momentSchema = z.strictObject({
  at: z.number(),
  by: z.enum(["user", "wake", "agent"]),
  label: z.enum(["answer", "now", "news", "silent"]),
  about: issueIdSchema.nullable(),
});
const TIMELINE = z.array(momentSchema).parse(JSON.parse(readFileSync(new URL("./news/fixtures/recorded-timeline.json", import.meta.url), "utf8")));

/**
 * News the chat would have posted, and how: a message at once (a push), or as the user wrote (on
 * open); or under the answer to what they wrote, in its message.
 */
type Posted = { at: number; notes: readonly News[]; how: "push" | "on-open" | "under-answer" };
/** What the chat shows for one of the user's messages, in order: their answer, carrying what waited, then any news its close lets out. */
type UserTurn = { at: number; label: z.infer<typeof momentSchema>["label"]; shows: ("answer" | "news")[] };

/** The timeline through the chat: answers post in the user's turn; news waits while unread; now never waits. */
function replayed(timeline: readonly z.infer<typeof momentSchema>[]): { posted: Posted[]; userTurns: UserTurn[]; nowWaited: number } {
  const posted: Posted[] = [];
  let waiting: News[] = [];
  let read = true;
  const userTurns: UserTurn[] = [];
  let nowWaited = 0;
  for (const [n, { at, by, label, about }] of timeline.entries()) {
    if (by === "user") {
      // why: nothing goes into a turn reading the user's message on its own; its answer carries what waits, else what waits follows as it closes.
      assert.deepEqual(due(waiting, { turn: "reading" }), [], "news never goes into the user's turn on its own");
      const shows: UserTurn["shows"] = label === "answer" ? ["answer"] : [];
      const carried = label === "answer" ? underAnswer(waiting, true) : [];
      const sent = carried.length > 0 ? carried : due(waiting, { turn: "closing" });
      if (carried.length > 0) posted.push({ at, notes: carried, how: "under-answer" });
      else if (sent.length > 0) {
        posted.push({ at, notes: sent, how: "on-open" });
        shows.push("news");
      }
      userTurns.push({ at, label, shows });
      waiting = waiting.filter((note) => !sent.includes(note));
      read = true;
    } else if (label === "now" || label === "news") {
      const note = newsOf(n, at, label, about);
      const sent = due([...waiting, note], { turn: "none", read });
      if (sent.length > 0) {
        posted.push({ at, notes: sent, how: "push" });
        read = false;
      } else if (note.urgency === "now") nowWaited += 1;
      waiting = [...waiting, note].filter((kept) => !sent.includes(kept));
    }
  }
  return { posted, userTurns, nowWaited };
}

const newsOf = (n: number, at: number, urgency: "now" | "news", about: string | null): Extract<News, { asks: null }> => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at,
  about: about === null ? null : { kind: "issue", issueId: issueIdSchema.parse(about) },
  unreadSummary: null,
  asks: null,
});

const { posted, userTurns, nowWaited } = replayed(TIMELINE);
const messages = posted.filter(({ how }) => how !== "under-answer");
const batches = posted.filter(({ notes }) => notes.length > 1);
const HOUR = 3_600_000;
/** Unprompted messages in each active hour, of UTC with at least one turn, an hour with none counted as 0, fewest first: as scripts/chat-noise measures them. */
const perHour = [...new Set(TIMELINE.map(({ at }) => Math.floor(at / HOUR)))].map((hour) => messages.filter(({ at }) => Math.floor(at / HOUR) === hour).length).sort((a, b) => a - b);
const rank = (sorted: readonly number[], p: number): number | undefined => sorted[Math.round(p * (sorted.length - 1))];

test("the fixture is the recorded timeline: 678 wakes, 113 of them spoke, and 148 unprompted messages, 18 of them now", () => {
  const unprompted = TIMELINE.filter(({ label }) => label === "now" || label === "news");
  assert.deepEqual(
    [TIMELINE.filter(({ by }) => by === "wake").length, TIMELINE.filter(({ by, label }) => by === "wake" && label !== "silent").length, unprompted.length, unprompted.filter(({ label }) => label === "now").length],
    [678, 113, 148, 18],
  );
});

test("148 unprompted messages become 84: 70 pushes, 14 delivered as the user writes; 19 user turns carry 28 updates under their answer", () => {
  assert.deepEqual([messages.length, messages.filter(({ how }) => how === "push").length, messages.filter(({ how }) => how === "on-open").length], [84, 70, 14]);
  const carried = posted.filter(({ how }) => how === "under-answer");
  assert.deepEqual([carried.length, carried.reduce((sum, { notes }) => sum + notes.length, 0)], [19, 28]);
});

test("unprompted messages per active hour meet the design's target, p90 ≤ 2 and max ≤ 5: over 101 active hours, p90 2 and max 4", () => {
  const [p90, max] = [rank(perHour, 0.9) ?? 0, perHour.at(-1) ?? 0];
  assert.ok(p90 <= 2 && max <= 5, `p90 ${p90}, max ${max}`);
  assert.deepEqual([perHour.length, p90, max], [101, 2, 4]);
});

test("no now note and no answer waits", () => {
  assert.equal(nowWaited, 0);
  const nows = TIMELINE.filter(({ label }) => label === "now");
  assert.deepEqual(
    nows.map(({ at }) => posted.some((message) => message.at === at && message.how === "push" && message.notes.some((note) => note.at === at && note.urgency === "now"))),
    nows.map(() => true),
    "each now note goes out, with a push, as it is written",
  );
  const answered = userTurns.filter(({ label }) => label === "answer");
  assert.equal(answered.length, 130);
  assert.deepEqual(
    answered.filter(({ shows }) => shows.length !== 1 || shows[0] !== "answer").map(({ at }) => at),
    [],
    "each answer is the one message of its user's own turn: what waited rides under it, and no news follows it",
  );
});

test("19 batches, in a message of their own or under an answer, hold 64 updates, which fold into 51 rows: median 2 a batch, p90 4, max 6", () => {
  const counts = batches.map(({ notes }) => rows(notes).length).sort((a, b) => a - b);
  assert.deepEqual(
    [batches.length, batches.reduce((sum, { notes }) => sum + notes.length, 0), counts.reduce((sum, count) => sum + count, 0)],
    [19, 64, 51],
  );
  assert.deepEqual([rank(counts, 0.5), rank(counts, 0.9), counts.at(-1)], [2, 4, 6]);
});
