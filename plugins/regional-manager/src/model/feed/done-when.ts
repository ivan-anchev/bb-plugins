import type { CriterionResult } from "../verdict/verdict.ts";
import type { Entry } from "./entry.ts";
import type { Judged, Round, RoundKey } from "./round.ts";

type NoVerdict = NonNullable<Round["verdict"]>["outcome"]["kind"];

export type Column = {
  number: number;
  key: RoundKey;
  sum: { kind: "judged"; result: CriterionResult; passed: number; of: number } | { kind: "verifying" } | { kind: "no-verdict"; outcome: NoVerdict };
};

export type Mark = { kind: "judged"; words: "these" | "earlier"; judged: Judged; at: number } | { kind: "unjudged" } | { kind: "verifying" } | { kind: "no-verdict"; outcome: NoVerdict };

export type DoneWhenRow = { criterion: string; marks: Mark[] };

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

function marksOf(criteria: readonly string[], round: Round, verdict: Verdict, rewordings: readonly Reworded[]): Mark[] {
  const sum = sumOf(round, verdict);
  if (sum.kind !== "judged") return criteria.map(() => sum);
  const since = rewordings.filter(({ at }) => at >= round.handed.at);
  return matchWords(criteria, verdict.criteria, since).map((match) => match ?? { kind: "unjudged" });
}

type JudgedMark = Extract<Mark, { kind: "judged" }>;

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
