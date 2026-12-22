import { MAX_SUMMARY, PUSH_SHOWN } from "../../src/model/chat/note.ts";
import { isAccepted, type Activity, type Message } from "./activity.ts";
import type { By } from "./turns.ts";

export type Spread = { median: number; p90: number; max: number };

export type Noise = {
  kind: Activity["kind"];
  activeHours: number;
  turns: Record<By, number>;
  wakes: { count: number; spoke: number };
  unprompted: { count: number; perHour: Spread; glance: Spread; withinPush: number; withinLimit: number };
  answers: { count: number; glance: Spread };
  pushes: { count: number; perHour: Spread };
  now: { count: number; pointers: number; pushes: number };
  glancePerHour: Spread;
  narratedTurns: number;
  unreadNews: number;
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
    answers: { count: answers.length, glance: spread(answers.map(({ glance }) => glance)) },
    pushes: { count: pushes.length, perHour: perHour(hours, pushes.map(({ at }) => ({ at, weight: 1 }))) },
    now: nowOf(activity.messages),
    glancePerHour: perHour(hours, activity.messages.map(({ at, glance }) => ({ at, weight: glance }))),
    narratedTurns: activity.narratedTurns,
    unreadNews: unreadNews(activity),
    calls: callsOf(activity.calls),
  };
}

function spread(values: readonly number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return { median: 0, p90: 0, max: 0 };
  const middle = (sorted.length - 1) / 2;
  const at = (rank: number): number => sorted[rank] ?? 0;
  return { median: (at(Math.floor(middle)) + at(Math.ceil(middle))) / 2, p90: at(Math.round(0.9 * (sorted.length - 1))), max: at(sorted.length - 1) };
}

const HOUR = 3_600_000;
const hourOf = (at: number): number => Math.floor(at / HOUR);

const activeHours = ({ turns }: Activity): number[] => [...new Set(turns.map(({ at }) => hourOf(at)))];

function perHour(hours: readonly number[], weighted: readonly { at: number; weight: number }[]): Spread {
  const sums = new Map(hours.map((hour) => [hour, 0]));
  for (const { at, weight } of weighted) sums.set(hourOf(at), (sums.get(hourOf(at)) ?? 0) + weight);
  return spread([...sums.values()]);
}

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

function nowOf(messages: readonly Message[]): Noise["now"] {
  const now = messages.filter(({ now }) => now);
  return { count: now.length, pointers: now.filter(({ pointer }) => pointer).length, pushes: now.filter(({ push }) => push).length };
}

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
