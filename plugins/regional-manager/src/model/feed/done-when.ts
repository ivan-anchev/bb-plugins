// An issue's Done when: each of its criteria as they read now, and each round's verdict on it. A round
// is matched to a criterion by the words it judged, never by place: a criterion reworded since a
// round shows that round's verdict as one on its earlier words, and one added since shows none, so a
// reworded or inserted criterion never shows a result that belonged to other words.
import type { CriterionResult } from "../verdict/verdict.ts";
import type { Judged, Round, RoundKey } from "./round.ts";

/**
 * A round with a column in Done when: its number, its key, which reads its body with each
 * criterion's evidence, and its verdict on its criteria in sum: failed when any failed, passed when
 * every one passed, else couldn't check, with how many of how many passed; or still to come.
 */
export type Column = { number: number; key: RoundKey; sum: { kind: "judged"; result: CriterionResult; passed: number; of: number } | { kind: "verifying" } };

/**
 * One round's mark on one criterion: its verdict on these very words, or on the criterion's earlier
 * words (a rewording), with the criterion as it judged it and its place in that round's check, where
 * its body has the evidence; none, as when the criterion was added after it; or still to come, while
 * the round is being checked.
 */
export type Mark = { kind: "judged"; words: "these" | "earlier"; judged: Judged; at: number } | { kind: "unjudged" } | { kind: "verifying" };

type JudgedMark = Extract<Mark, { kind: "judged" }>;

/** A criterion as it reads now, and each column's mark on it, in the columns' order. */
export type DoneWhenRow = { criterion: string; marks: Mark[] };

/** The columns, one per round with a verdict on its criteria or one still to come, and a row per criterion. */
export function doneWhen(criteria: readonly string[], rounds: readonly Round[]): { columns: Column[]; rows: DoneWhenRow[] } {
  const shown = rounds.flatMap(({ number, key, verdict, inFlight }) => (verdict !== null && (verdict.criteria.length > 0 || inFlight) ? [{ column: { number, key, sum: sumOf(verdict.criteria) }, judged: verdict.criteria }] : []));
  const byRound = shown.map(({ judged }) => marksOf(criteria, judged));
  return {
    columns: shown.map(({ column }) => column),
    rows: criteria.map((criterion, i) => ({ criterion, marks: byRound.map((marks) => marks[i]) })),
  };
}

function sumOf(judged: readonly Judged[]): Column["sum"] {
  if (judged.length === 0) return { kind: "verifying" };
  const results = judged.map(({ result }) => result);
  const passed = results.filter((result) => result === "pass").length;
  const result = results.includes("fail") ? "fail" : passed === results.length ? "pass" : "unverifiable";
  return { kind: "judged", result, passed, of: results.length };
}

/** How alike two wordings must be, as the share of their words they have in common, to be one criterion reworded. */
const REWORDED = 0.5;

/** A round's mark on each criterion as it reads now: still to come while it judged none yet, else by the words it judged (matchWords). */
function marksOf(criteria: readonly string[], judged: readonly Judged[]): Mark[] {
  if (judged.length === 0) return criteria.map(() => ({ kind: "verifying" }));
  return matchWords(criteria, judged).map((match) => match ?? { kind: "unjudged" });
}

/**
 * For each criterion as it reads now, the one a round judged with the same words; then, among those
 * left on both sides, the most alike pairs at least REWORDED alike (the nearer in place first on a
 * tie), as a rewording; null for a criterion matched to none.
 */
function matchWords(criteria: readonly string[], judged: readonly Judged[]): (JudgedMark | null)[] {
  const taken = new Set<number>();
  const take = (at: number, words: JudgedMark["words"]): JudgedMark => {
    taken.add(at);
    return { kind: "judged", words, judged: judged[at], at };
  };
  const matched = criteria.map((criterion) => {
    const at = judged.findIndex((one, place) => !taken.has(place) && one.criterion === criterion);
    return at === -1 ? null : take(at, "these");
  });
  const rewordings = criteria
    .flatMap((criterion, i) => (matched[i] !== null ? [] : judged.flatMap((one, at) => (taken.has(at) ? [] : [{ i, at, alike: likeness(criterion, one.criterion) }]))))
    .filter(({ alike }) => alike >= REWORDED)
    .sort((a, b) => b.alike - a.alike || Math.abs(a.i - a.at) - Math.abs(b.i - b.at));
  for (const { i, at } of rewordings) {
    if (matched[i] === null && !taken.has(at)) matched[i] = take(at, "earlier");
  }
  return matched;
}

/** How alike two wordings are: the share of their distinct words they have in common (Dice), 0 to 1. */
function likeness(a: string, b: string): number {
  const [x, y] = [wordsOf(a), wordsOf(b)];
  const total = x.size + y.size;
  return total === 0 ? 0 : (2 * [...x].filter((word) => y.has(word)).length) / total;
}

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
