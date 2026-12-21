// How noisy a manager is, measured the same way before and after its chat: per active hour (an hour
// of UTC with at least one turn), what reaches the user unasked and what they read; per message,
// what they read at a glance; how often a wake stays quiet; what a batch holds; and how often the
// plugin refuses a crew_reply, and why. Pure: it measures an Activity (activity.ts).
import { MAX_SUMMARY, PUSH_SHOWN } from "../../src/model/chat/note.ts";
import { isAccepted, type Activity, type Batch, type Message } from "./activity.ts";
import type { By } from "./turns.ts";

/** The middle, the 90th percentile and the most of a set of numbers (0 for none). */
export type Spread = { median: number; p90: number; max: number };

export type Noise = {
  kind: Activity["kind"];
  activeHours: number;
  turns: Record<By, number>;
  wakes: { count: number; spoke: number };
  unprompted: { count: number; perHour: Spread; glance: Spread; withinPush: number; withinLimit: number };
  /** Messages answering the user; how many of them carried the news that waited under them, and how many updates rode there. */
  answers: { count: number; glance: Spread; carrying: number; carried: number };
  /** Estimated: a chat's log holds no reads (activity.ts chatActivity). */
  pushes: { count: number; perHour: Spread };
  /** The messages marked now, how many of them point to a question on an issue, and how many of them the estimator counts as pushes (activity.ts chatActivity: all but those whose newest update was written more than 2 s before they posted). */
  now: { count: number; pointers: number; pushes: number };
  /** Characters the user reads at a glance in an active hour, every message counted. */
  glancePerHour: Spread;
  narratedTurns: number;
  /** The most news messages unread at once, now messages and answers aside, when the user reads only as they write. */
  unreadNews: number;
  /** Batches of more than one update. */
  batches: { count: number; updates: number; rows: number; updatesPerBatch: Spread; rowsPerBatch: Spread; replacedShown: number };
  calls: { count: number; refusedLength: number; refusedOther: number; unrecovered: number; nowKept: number };
};

export function noiseOf(activity: Activity): Noise {
  const hours = activeHours(activity);
  const unprompted = activity.messages.filter(({ prompted }) => !prompted);
  const answers = activity.messages.filter(({ prompted }) => prompted);
  const pushes = activity.messages.filter(({ push }) => push);
  return {
    kind: activity.kind,
    activeHours: hours.length,
    turns: activity.started,
    wakes: { count: activity.wakes.length, spoke: activity.wakes.filter(({ spoke }) => spoke).length },
    unprompted: {
      count: unprompted.length,
      perHour: perHour(hours, unprompted.map(({ at }) => ({ at, weight: 1 }))),
      glance: spread(unprompted.map(({ glance }) => glance)),
      withinPush: unprompted.filter(({ glance }) => glance <= PUSH_SHOWN).length,
      withinLimit: unprompted.filter(({ glance }) => glance <= MAX_SUMMARY).length,
    },
    answers: { count: answers.length, glance: spread(answers.map(({ glance }) => glance)), ...carriedBy(answers) },
    pushes: { count: pushes.length, perHour: perHour(hours, pushes.map(({ at }) => ({ at, weight: 1 }))) },
    now: nowOf(activity.messages),
    glancePerHour: perHour(hours, activity.messages.map(({ at, glance }) => ({ at, weight: glance }))),
    narratedTurns: activity.narratedTurns,
    unreadNews: unreadNews(activity),
    batches: batchesOf(activity.messages),
    calls: callsOf(activity.calls),
  };
}

// ------------------------------------------------------------------ layer 2

/** The median, p90 and max of `values`, as the baseline was first measured: the median halfway between the middle two, a percentile the value at its rounded rank. */
function spread(values: readonly number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return { median: 0, p90: 0, max: 0 };
  const middle = (sorted.length - 1) / 2;
  const at = (rank: number): number => sorted[rank] ?? 0;
  return { median: (at(Math.floor(middle)) + at(Math.ceil(middle))) / 2, p90: at(Math.round(0.9 * (sorted.length - 1))), max: at(sorted.length - 1) };
}

const HOUR = 3_600_000;
const hourOf = (at: number): number => Math.floor(at / HOUR);

/** The hours, of UTC, with at least one turn: every measure per hour counts what each turn showed in the hour it started. */
const activeHours = ({ turns }: Activity): number[] => [...new Set(turns.map(({ at }) => hourOf(at)))];

/** The spread over active hours of what fell in each, an hour with none counted as 0. */
function perHour(hours: readonly number[], weighted: readonly { at: number; weight: number }[]): Spread {
  const sums = new Map(hours.map((hour) => [hour, 0]));
  for (const { at, weight } of weighted) sums.set(hourOf(at), (sums.get(hourOf(at)) ?? 0) + weight);
  return spread([...sums.values()]);
}

/** The most news messages unread at once, now messages and answers aside (the design's target), when the user reads only as they write: each user's turn reads all. */
function unreadNews({ turns, messages }: Activity): number {
  const reads = turns.filter(({ by }) => by === "user").map(({ at }) => ({ at, unread: false }));
  const posts = messages.filter(({ prompted, now }) => !prompted && !now).map(({ at }) => ({ at, unread: true }));
  let unread = 0;
  let most = 0;
  for (const event of [...reads, ...posts].sort((a, b) => a.at - b.at)) {
    unread = event.unread ? unread + 1 : 0;
    most = Math.max(most, unread);
  }
  return most;
}

/** How many answers carried news under them, and how many updates rode there. */
function carriedBy(answers: readonly Message[]): Pick<Noise["answers"], "carrying" | "carried"> {
  const carrying = answers.flatMap(({ batch }) => (batch === null ? [] : [batch.updates]));
  return { carrying: carrying.length, carried: carrying.reduce((sum, updates) => sum + updates, 0) };
}

/** The now messages: how many point to a question on an issue, and how many the push estimate counts. */
function nowOf(messages: readonly Message[]): Noise["now"] {
  const now = messages.filter(({ now }) => now);
  return { count: now.length, pointers: now.filter(({ pointer }) => pointer).length, pushes: now.filter(({ push }) => push).length };
}

function batchesOf(messages: readonly Message[]): Noise["batches"] {
  const batches = messages.flatMap(({ batch }) => (batch !== null && batch.updates > 1 ? [batch] : []));
  const total = (count: (batch: Batch) => number): number => batches.reduce((sum, batch) => sum + count(batch), 0);
  return {
    count: batches.length,
    updates: total(({ updates }) => updates),
    rows: total(({ rows }) => rows),
    updatesPerBatch: spread(batches.map(({ updates }) => updates)),
    rowsPerBatch: spread(batches.map(({ rows }) => rows)),
    replacedShown: total(({ replacedShown }) => replacedShown),
  };
}

/** The crew_reply calls: how many the plugin refused, by why; how many refusals no accepted call followed in their turn; how many now notes waited. */
function callsOf(calls: Activity["calls"]): Noise["calls"] {
  const refused = (why: string) => calls.filter(({ reply }) => reply.outcome === "refused" && reply.why === why).length;
  const unrecovered = calls.filter(({ turn, reply }, at) => reply.outcome === "refused" && !calls.slice(at + 1).some((later) => later.turn === turn && isAccepted(later.reply))).length;
  return {
    count: calls.length,
    refusedLength: refused("length"),
    refusedOther: refused("other"),
    unrecovered,
    nowKept: calls.filter(({ reply }) => reply.now && reply.outcome === "kept").length,
  };
}
