// An issue's Done when: each of its criteria as they read now, and each round's verdict on it. A round
// is matched to a criterion by the words it judged, never by place: the same words, or earlier words
// the manager said it reworded into these since the round (log-event.ts reworded), followed edit by
// edit. A criterion added since a round, however alike its words, shows no verdict from it.
import type { CriterionResult } from "../verdict/verdict.ts";
import type { Entry } from "./entry.ts";
import type { Judged, Round, RoundKey } from "./round.ts";

/** What a round's verdict says of its criteria when it judged none: why, by its outcome (round.ts). */
type NoVerdict = NonNullable<Round["verdict"]>["outcome"]["kind"];

/**
 * A round with a verdict, which has a column in Done when: its number, its key, which reads its body
 * with each criterion's evidence, and its verdict on its criteria in sum: failed when any failed,
 * passed when every one passed, else couldn't check, with how many of how many passed; still to come;
 * or none, as when its check couldn't run.
 */
export type Column = {
  number: number;
  key: RoundKey;
  sum: { kind: "judged"; result: CriterionResult; passed: number; of: number } | { kind: "verifying" } | { kind: "no-verdict"; outcome: NoVerdict };
};

/**
 * One round's mark on one criterion: its verdict on these very words, or on the criterion's earlier
 * words, with the criterion as it judged it and its place in that round's check, where its body has
 * the evidence; none, as for a criterion added after it; still to come; or none at all, as its round
 * has no verdict on any criterion.
 */
export type Mark = { kind: "judged"; words: "these" | "earlier"; judged: Judged; at: number } | { kind: "unjudged" } | { kind: "verifying" } | { kind: "no-verdict"; outcome: NoVerdict };

/** A criterion as it reads now, and each column's mark on it, in the columns' order. */
export type DoneWhenRow = { criterion: string; marks: Mark[] };

/** The issue's criteria as they read now, against its feed's rounds and the rewordings logged among them: a column per round with a verdict, and a row per criterion. */
export function doneWhen(criteria: readonly string[], entries: readonly Entry[]): { columns: Column[]; rows: DoneWhenRow[] } {
  const rewordings = entries.flatMap((entry) => (entry.kind === "logged" && entry.event.kind === "reworded" ? [{ at: entry.at, was: entry.event.was, now: entry.event.now }] : []));
  const rounds = entries.flatMap((entry) => (entry.kind === "round" && entry.round.verdict !== null ? [{ round: entry.round, verdict: entry.round.verdict }] : []));
  const byRound = rounds.map(({ round, verdict }) => marksOf(criteria, round, verdict, rewordings));
  return {
    columns: rounds.map(({ round, verdict }) => ({ number: round.number, key: round.key, sum: sumOf(round, verdict) })),
    rows: criteria.map((criterion, i) => ({ criterion, marks: byRound.map((marks) => marks[i]) })),
  };
}

type Verdict = NonNullable<Round["verdict"]>;
type Reworded = { at: number; was: string; now: string };

function sumOf({ inFlight }: Round, { outcome, criteria }: Verdict): Column["sum"] {
  if (criteria.length > 0) {
    const results = criteria.map(({ result }) => result);
    const passed = results.filter((result) => result === "pass").length;
    const result = results.includes("fail") ? "fail" : passed === results.length ? "pass" : "unverifiable";
    return { kind: "judged", result, passed, of: results.length };
  }
  return inFlight ? { kind: "verifying" } : { kind: "no-verdict", outcome: outcome.kind };
}

/** A round's mark on each criterion as it reads now (Mark). */
function marksOf(criteria: readonly string[], round: Round, verdict: Verdict, rewordings: readonly Reworded[]): Mark[] {
  const sum = sumOf(round, verdict);
  if (sum.kind !== "judged") return criteria.map(() => sum);
  // why at or after: an edit in the handoff's own millisecond may follow it, and one before it left words the round judged as they are.
  const since = rewordings.filter(({ at }) => at >= round.handed.at);
  return matchWords(criteria, verdict.criteria, since).map((match) => match ?? { kind: "unjudged" });
}

type JudgedMark = Extract<Mark, { kind: "judged" }>;

/**
 * For each criterion as it reads now, the one a round judged with these words, or with words that
 * the rewordings `since` it, in order, turned into these; its very words first. null: none.
 */
function matchWords(criteria: readonly string[], judged: readonly Judged[], since: readonly Reworded[]): (JudgedMark | null)[] {
  const matched: (JudgedMark | null)[] = criteria.map(() => null);
  const traced = judged.map((one, at) => ({ one, at, now: since.reduce((words, { was, now }) => (words === was ? now : words), one.criterion) }));
  const unchanged = traced.filter(({ one, now }) => now === one.criterion);
  for (const { one, at, now } of [...unchanged, ...traced.filter((trace) => !unchanged.includes(trace))]) {
    const place = criteria.findIndex((criterion, i) => matched[i] === null && criterion === now);
    if (place !== -1) matched[place] = { kind: "judged", words: now === one.criterion ? "these" : "earlier", judged: one, at };
  }
  return matched;
}
