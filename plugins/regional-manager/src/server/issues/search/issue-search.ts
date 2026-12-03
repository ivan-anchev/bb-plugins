// Finds a regional manager's issues, open or closed, by words or an id: what was done, decided,
// tried or rejected before. issue_search returns them when the manager asks, and issue_create names
// the ones a new title shares words with.
//
// why no index and no stored state: the corpus is one manager's issues, read whole by every board
// read anyway, and a scan of them takes milliseconds. An index would be a second home for titles,
// decisions and handoff summaries, kept in step by every writer of each.
import { decisionEntryText, type IssueDecision } from "../../../model/decision.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { headlineText } from "../../../model/issue/status.ts";
import { clipped } from "../../../model/one-line.ts";
import type { IssueRead } from "../views/issue-facts.ts";

/** One issue as a search reads it: the board's read of it, and its decisions, oldest first. */
export type Searchable = { read: IssueRead; decisions: readonly IssueDecision[] };

/**
 * An issue a search found. `because`: the latest decision or handoff summary a query term matched
 * in, on one line, when that term matched nothing its line already shows (its id, title,
 * description or headline); null otherwise. `terms`: how many of the query's terms it matched.
 */
export type Found = { searchable: Searchable; because: string | null; terms: number };

/** The most issues one search returns. */
const MAX_FOUND = 12;

/**
 * The issues matching `query`, best first, up to MAX_FOUND, with how many matched in all. An issue
 * matches when any term of the query does. Each term weighs as rare as it is among the issues
 * (BM25's idf), times the weight of the field it matched in; of two equal scores, the later issue
 * comes first, as the likelier current word on it.
 */
export function searchIssues(all: readonly Searchable[], query: string): { found: Found[]; total: number } {
  const docs = all.map(docOf);
  const terms = weighed(termsOf(query), docs);
  const ranked = docs
    .map((doc, filed) => ({ doc, filed, matched: matchesIn(doc, terms) }))
    .filter(({ matched }) => matched.length > 0)
    .map((hit) => ({ ...hit, score: scoreOf(hit.matched) }))
    .sort((a, b) => b.score - a.score || b.filed - a.filed);
  return {
    total: ranked.length,
    found: ranked.slice(0, MAX_FOUND).map(({ doc, matched }) => ({ searchable: doc.searchable, because: becauseOf(doc, matched), terms: matched.length })),
  };
}

// ——— terms and words ———

/** A query's term: an issue id, matched whole, or a lowercased word, which from four letters on also matches the words it begins ("verif" finds verifier). */
type Term = { text: string; prefix: boolean };

/** Words a search never matches on, as they join half of all titles: "Retry webhooks with backoff" shares nothing with "Add a dashboard". */
const STOP_WORDS = new Set(["an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it", "its", "no", "not", "of", "on", "or", "the", "to", "with"]);

/** A run of letters and digits, hyphens inside it kept, so an id such as BBP-59 is one token. */
const TOKEN = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;

/** Text's words: each issue id whole and uppercased, every other word of two or more letters or digits lowercased, stop words left out. */
function wordsOf(text: string): string[] {
  return (text.match(TOKEN) ?? []).flatMap((token) => {
    const id = token.toUpperCase();
    if (issueIdSchema.safeParse(id).success) return [id];
    return token
      .toLowerCase()
      .split("-")
      .filter((word) => word.length >= 2 && !STOP_WORDS.has(word));
  });
}

/** A query's terms, each once. */
function termsOf(query: string): Term[] {
  return [...new Set(wordsOf(query))].map((text) => ({ text, prefix: text.length >= 4 && !issueIdSchema.safeParse(text).success }));
}

const matches = (term: Term, word: string): boolean => word === term.text || (term.prefix && word.startsWith(term.text));

// ——— an issue's fields ———

/** Where a term matched, heaviest first: the issue's own id, its title, the rest its line shows, or a line that says why. */
type Field = "id" | "title" | "shown" | "why";

const FIELD_WEIGHT: Record<Field, number> = { id: 5, title: 3, shown: 1, why: 1 };

/**
 * An issue's words by field. `why`: its decisions in issue_read's words and every handoff summary
 * on its record, oldest first. why every summary, the latest included: a merged issue's headline
 * is "Merged #41", so its final summary shows nowhere else. why no brief, comment or report: a
 * brief is a plan that matches everything, and the line names the report's file.
 */
type Doc = {
  searchable: Searchable;
  id: string;
  title: readonly string[];
  shown: readonly string[];
  why: readonly { line: string; words: readonly string[] }[];
};

function docOf(searchable: Searchable): Doc {
  const { view, record } = searchable.read;
  const { issue } = view;
  const decisions = searchable.decisions.map((decision) => ({ at: decision.at, line: decisionEntryText(decision) }));
  const summaries = record.map(({ handoff }) => ({ at: handoff.at, line: `${handoff.agentId}'s handoff (${handoff.status}): ${handoff.summary}` }));
  const why = [...decisions, ...summaries].sort((a, b) => a.at - b.at).map(({ line }) => ({ line, words: wordsOf(line) }));
  return { searchable, id: issue.id, title: wordsOf(issue.title), shown: wordsOf(`${issue.description} ${headlineText(view)}`), why };
}

/** The heaviest field `term` matches in, or null. */
function fieldOf(doc: Doc, term: Term): Field | null {
  if (doc.id === term.text) return "id";
  if (doc.title.some((word) => matches(term, word))) return "title";
  if (doc.shown.some((word) => matches(term, word))) return "shown";
  return doc.why.some(({ words }) => words.some((word) => matches(term, word))) ? "why" : null;
}

// ——— ranking ———

/** A term with how rare it is among the issues. */
type Weighed = Term & { weight: number };

type Matched = { term: Weighed; field: Field };

const matchesIn = (doc: Doc, terms: readonly Weighed[]): Matched[] =>
  terms.flatMap((term) => {
    const field = fieldOf(doc, term);
    return field === null ? [] : [{ term, field }];
  });

/** Each term with how rare it is among the issues: BM25's idf, ln(1 + (N − n + 0.5) / (n + 0.5)), where n issues of N match it. */
const weighed = (terms: readonly Term[], docs: readonly Doc[]): Weighed[] =>
  terms.map((term) => {
    const n = docs.filter((doc) => fieldOf(doc, term) !== null).length;
    return { ...term, weight: Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) };
  });

const scoreOf = (matched: readonly Matched[]): number => matched.reduce((sum, { term, field }) => sum + term.weight * FIELD_WEIGHT[field], 0);

/** The latest line that says why holding a term the issue's own line doesn't show, cut to 200 characters; null when every term matched there. */
function becauseOf(doc: Doc, matched: readonly Matched[]): string | null {
  const hidden = matched.filter(({ field }) => field === "why").map(({ term }) => term);
  const line = doc.why.filter(({ words }) => hidden.some((term) => words.some((word) => matches(term, word)))).at(-1);
  return line === undefined ? null : clipped(line.line, 200);
}
