// The noise as a person reads it: one line per measure, its median, p90 and max where it has them,
// and the chat design's target beside it, marked met (✓) or missed (✗), per UTC hour with a turn.
// Targets the log can't show (no push while the user reads; waiting news within a second of the
// read) are left to a live check: the log holds no reads, so a chat's pushes are an estimate.
import type { Noise, Spread } from "./noise.ts";

/** The report's lines, under a heading naming the thread and the window measured. */
export function reportLines(heading: string, noise: Noise): string[] {
  const { unprompted, answers, pushes, wakes, batches, calls } = noise;
  const quiet = wakes.count - wakes.spoke;
  return [
    heading,
    `${noise.kind === "chat" ? "A manager with a chat" : "A manager with one thread"}: active hours: ${noise.activeHours}; turns: ${noise.turns.user} the user's, ${noise.turns.wake} wakes, ${noise.turns.agent} agents'.`,
    "",
    `${"".padEnd(LABEL)}${["median", "p90", "max"].map((head) => head.padStart(NUMBER)).join("")}   target`,
    row("Unprompted messages / hour", unprompted.perHour, met(unprompted.perHour.p90 <= 2 && unprompted.perHour.max <= 5, "p90 ≤ 2, max ≤ 5")),
    row(noise.kind === "chat" ? "Pushes / hour (estimate)" : "Pushes / hour", pushes.perHour, met(pushes.perHour.p90 <= 2 && pushes.perHour.max <= 4, "p90 ≤ 2, max ≤ 4")),
    row("Glance, unprompted message", unprompted.glance, met(unprompted.glance.max <= 180 && unprompted.glance.median <= 140, "every one ≤ 180, median ≤ 140")),
    row("Glance, answer", answers.glance, met(answers.glance.max <= 180 && answers.glance.median <= 140, "every one ≤ 180, median ≤ 140")),
    row("Glance / hour, every message", noise.glancePerHour, ""),
    row("Updates / batch of 2 or more", batches.updatesPerBatch, ""),
    row("Rows / batch of 2 or more", batches.rowsPerBatch, ""),
    "",
    `Unprompted messages: ${unprompted.count}, ${unprompted.within180} within 180 characters at a glance, ${unprompted.within280} within 280. Answers: ${answers.count}. Pushes: ${pushes.count}${noise.kind === "chat" ? PUSH_ESTIMATE : ""}.`,
    ...(noise.kind === "chat"
      ? [
          `Updates that rode under answers: ${answers.carried}, in ${answers.carrying} of the ${answers.count} answers; each counts as part of its answer, not as an unprompted message.`,
          `Now messages: ${noise.now.count}, ${noise.now.pointers} of them pointing to a question on an issue; each is unprompted, and ${noise.now.pushes} counted as pushes: one that waited for the user's turn to close is not.`,
        ]
      : []),
    `Wakes: ${wakes.count}, ${wakes.spoke} spoke (${percent(wakes.spoke, wakes.count)}), ${quiet} quiet (${percent(quiet, wakes.count)}).`,
    `Turns that showed more than one message: ${noise.narratedTurns}.`,
    `Most news messages unread at once, now messages and answers aside, read only as the user writes: ${noise.unreadNews}. ${met(noise.unreadNews <= 1, "at most 1")}`,
    `Batches of 2 or more updates: ${batches.count}, holding ${batches.updates} updates in ${batches.rows} rows, each dated (the chatNotes read requires every update's time); updates shown as current that a later one replaced: ${batches.replacedShown} ${met(batches.replacedShown === 0, "none")}.`,
    ...(noise.kind === "chat" ? callLines(calls) : []),
  ];
}

// ------------------------------------------------------------------ layer 2

const PUSH_ESTIMATE = ", an estimate: every unprompted message but news that waited for the user's read or message, as if they were away whenever one was sent";
const LABEL = 32;
const NUMBER = 9;

function row(label: string, { median, p90, max }: Spread, target: string): string {
  return `${label.padEnd(LABEL)}${[median, p90, max].map((value) => String(Math.round(value * 10) / 10).padStart(NUMBER)).join("")}   ${target}`;
}

const met = (holds: boolean, target: string): string => `${holds ? "✓" : "✗"} ${target}`;
const percent = (part: number, whole: number): string => `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`;

function callLines(calls: Noise["calls"]): string[] {
  const share = (count: number) => (calls.count === 0 ? 0 : count / calls.count);
  return [
    `crew_reply calls: ${calls.count}; refused for length ${calls.refusedLength} (${percent(calls.refusedLength, calls.count)}) ${met(share(calls.refusedLength) <= 0.1, "at most 10%")}; for a missing line ${calls.refusedLine} (${percent(calls.refusedLine, calls.count)}) ${met(share(calls.refusedLine) <= 0.2, "at most 20%")}; for anything else ${calls.refusedOther}.`,
    `Refusals no accepted call followed in their turn: ${calls.unrecovered} ${met(calls.unrecovered === 0, "none")}. Now notes that waited: ${calls.nowKept} ${met(calls.nowKept === 0, "none")}.`,
  ];
}
