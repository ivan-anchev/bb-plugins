import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { issueIdSchema } from "../issue/issue.ts";
import { coordinatorIdSchema } from "../role.ts";
import { rows } from "./news/batch.ts";
import { delivery, underAnswer, type Delivery } from "./news/delivery.ts";
import { noteIdSchema, type News, type NoteId } from "./note.ts";

// The user's own manager, thr_yy5n7jt7zj, as if it had had its chat: its recorded timeline from
// 2026-11-23 to sequence 38,582, replayed through the chat's delivery rule (delivery) and its rows. The
// fixture holds no words: each turn's time, who started it, a label and the issue its message is
// about, written by `node scripts/chat-noise.ts thr_yy5n7jt7zj --since 2026-11-23 --to-seq 38582 --timeline`
// (scripts/chat-noise/timeline.ts says how it labels). The reader is the most pessimistic one: the
// user reads the chat only as they write to it.
//
// Expected, from the chat-noise design (package A's labels, rechecked by its judge), with news never
// waiting for a read (BBP-322): 148 unprompted updates make 70 messages, each a push, 18 of them the
// now notes, each starting its own, and the other 78 join the unread news message the chat ends on,
// of any kind, as rows, with no message or push: per active hour, p90 2 and max 4, against the
// design's p90 ≤ 2 and max ≤ 5. 38 messages end up holding more than one update, 116 updates in all,
// which fold into 98 rows (median 2 a message, p90 4, max 7).
// Nothing waits for the reader: the timeline holds no news written while the user's turn was open,
// so none rides under an answer. Nothing the user must act on, and no answer, ever waits.

const momentSchema = z.strictObject({
  at: z.number(),
  by: z.enum(["user", "wake", "agent"]),
  label: z.enum(["answer", "now", "news", "silent"]),
  about: issueIdSchema.nullable(),
});
const TIMELINE = z.array(momentSchema).parse(JSON.parse(readFileSync(new URL("./news/fixtures/recorded-timeline.json", import.meta.url), "utf8")));

/**
 * News the chat would have posted, and how: a message at once (a push), or as the user's turn closed
 * (on open); under the answer to what they wrote, in its message; or as rows of the unread news
 * message the chat ended on (joined), which makes no message and no push.
 */
type Posted = { at: number; notes: readonly News[] } & ({ how: "push" | "on-open" | "under-answer" } | { how: "joined"; into: NoteId });
/** What the chat shows for one of the user's messages, in order: their answer, carrying what waited, then any news its close lets out. */
type UserTurn = { at: number; label: z.infer<typeof momentSchema>["label"]; shows: ("answer" | "news")[] };

/**
 * The timeline through the chat: answers post in the user's turn; news goes out at once, joining the
 * unread news message the chat ends on, or as a message of its own; now never waits. `unread`: that
 * message, by the note it is kept under; null: the chat ends on none, or the user has read it.
 */
function replayed(timeline: readonly z.infer<typeof momentSchema>[]): { posted: Posted[]; userTurns: UserTurn[]; nowWaited: number; held: number } {
  const posted: Posted[] = [];
  let waiting: News[] = [];
  let unread: NoteId | null = null;
  const userTurns: UserTurn[] = [];
  let nowWaited = 0;
  let held = 0;
  /** Sends what `planned` says, at `at`, each posted message as `how`; the notes sent. The chat then ends on the last posted message, unread, news of any kind, or still on the one rows joined. */
  const send = (at: number, { joins, posts }: Delivery, how: "push" | "on-open"): News[] => {
    if (joins !== null) posted.push({ at, notes: joins.notes, how: "joined", into: joins.message });
    for (const notes of posts) posted.push({ at, notes, how });
    const last = posts.at(-1);
    if (last !== undefined) unread = keptUnder(last);
    return [...(joins?.notes ?? []), ...posts.flat()];
  };
  for (const [n, { at, by, label, about }] of timeline.entries()) {
    if (by === "user") {
      // why: nothing goes into a turn reading the user's message on its own; its answer carries what waits, else what waits follows as it closes.
      assert.deepEqual(delivery(waiting, { turn: "reading" }), { joins: null, posts: [] }, "news never goes into the user's turn on its own");
      const shows: UserTurn["shows"] = label === "answer" ? ["answer"] : [];
      const carried = label === "answer" ? underAnswer(waiting, true) : [];
      if (carried.length > 0) posted.push({ at, notes: carried, how: "under-answer" });
      // why the chat ends on no unread news first: bb marked it read as the user sent, and an answer is no news message.
      unread = null;
      const sent = send(at, delivery(waiting.filter((note) => !carried.includes(note)), { turn: "closing" }), "on-open");
      if (sent.length > 0) shows.push("news");
      userTurns.push({ at, label, shows });
      waiting = waiting.filter((note) => !carried.includes(note) && !sent.includes(note));
    } else if (label === "now" || label === "news") {
      const note = newsOf(n, at, label, about);
      const sent = send(at, delivery([...waiting, note], { turn: "none", unread }), "push");
      if (note.urgency === "now" && !sent.includes(note)) nowWaited += 1;
      waiting = [...waiting, note].filter((kept) => !sent.includes(kept));
      held += waiting.length;
    }
  }
  return { posted, userTurns, nowWaited, held };
}

/** The note a message of `notes` is kept under: its oldest. */
const keptUnder = (notes: readonly News[]): NoteId | null => [...notes].sort((a, b) => a.at - b.at)[0]?.id ?? null;

const newsOf = (n: number, at: number, urgency: "now" | "news", about: string | null): Extract<News, { asks: null }> => ({
  id: noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
  coordinatorId: coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10"),
  summary: `Update ${n}.`,
  visual: null,
  details: null,
  urgency,
  at,
  about: about === null ? null : { kind: "issue", issueId: issueIdSchema.parse(about) },
  asks: null,
});

const { posted, userTurns, nowWaited, held } = replayed(TIMELINE);
const messages = posted.filter(({ how }) => how === "push" || how === "on-open");
const joined = posted.filter((each) => each.how === "joined");
/** Each message's news as it reads in the end: an answer's, or a news message's with the rows that joined it. */
const read = posted.flatMap((each) => {
  if (each.how === "under-answer") return [each.notes];
  if (each.how === "joined") return [];
  const into = keptUnder(each.notes);
  return [[...each.notes, ...joined.filter((rows) => rows.into === into).flatMap(({ notes }) => notes)]];
});
const batches = read.filter((notes) => notes.length > 1);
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

test("148 unprompted updates make 70 messages, each a push as it is written, every now note starting its own; the other 78 join the unread news message as rows, and none waits for the reader", () => {
  assert.deepEqual([messages.length, messages.filter(({ how }) => how === "push").length, messages.filter(({ how }) => how === "on-open").length], [70, 70, 0]);
  assert.deepEqual(messages.filter(({ notes }) => notes.some(({ urgency }) => urgency === "now")).map(({ notes }) => notes.length), TIMELINE.filter(({ label }) => label === "now").map(() => 1), "each now note posts a message of its own, with nothing else in it as it goes out");
  assert.deepEqual([joined.length, joined.reduce((sum, { notes }) => sum + notes.length, 0)], [78, 78]);
  assert.ok(joined.every(({ notes }) => notes.every(({ urgency }) => urgency === "news")), "only plain news joins");
  assert.equal(held, 0, "no note is left waiting after the wake that wrote it");
  assert.deepEqual(posted.filter(({ how }) => how === "under-answer"), [], "no news was written while the user's turn was open");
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

test("38 messages end up holding more than one update, 116 in all, which fold into 98 rows: median 2 a message, p90 4, max 7", () => {
  const counts = batches.map((notes) => rows(notes).length).sort((a, b) => a - b);
  assert.deepEqual(
    [batches.length, batches.reduce((sum, notes) => sum + notes.length, 0), counts.reduce((sum, count) => sum + count, 0)],
    [38, 116, 98],
  );
  assert.deepEqual([rank(counts, 0.5), rank(counts, 0.9), counts.at(-1)], [2, 4, 7]);
});


