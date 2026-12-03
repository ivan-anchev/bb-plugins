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
 * An issue a search found. `because`: the latest decision or handoff summary holding a query term
 * its search line doesn't show (that line shows its id, title and headline), quoted around that
 * term on one line; null when there is none. `shared`: how many distinct words of the issue the
 * query's terms matched, each term and each word counted once ("build builder" shares one word
 * with "Builder overhaul").
 */
export type Found = { searchable: Searchable; because: string | null; shared: number };

/**
 * Every issue matching `query`, best first. An issue matches when any term of the query does. Each
 * term weighs as rare as it is among the issues (BM25's idf), times the weight of the heaviest
 * field it matched in; of two equal scores, the later issue comes first, as the likelier current
 * word on it.
 */
export function searchIssues(all: readonly Searchable[], query: string): Found[] {
  const docs = all.map(docOf);
  const terms = weighed(termsOf(query), docs);
  return docs
    .map((doc, filed) => ({ doc, filed, hits: hitsIn(doc, terms) }))
    .filter(({ hits }) => hits.length > 0)
    .map((hit) => ({ ...hit, score: scoreOf(hit.hits) }))
    .sort((a, b) => b.score - a.score || b.filed - a.filed)
    .map(({ doc, hits }) => ({ searchable: doc.searchable, because: becauseOf(doc, hits), shared: sharedWords(hits) }));
}

// ——— terms and words ———

/** A query's term: an issue id, matched whole, or a lowercased word, which from four letters on also matches the words it begins ("veri" finds verifier). */
type Term = { text: string; prefix: boolean };

/** Words a search never matches on, as they join half of all titles: "Retry webhooks with backoff" shares nothing with "Add a dashboard". */
const STOP_WORDS = new Set(["an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it", "its", "no", "not", "of", "on", "or", "the", "to", "with"]);

/** A run of letters and digits, hyphens inside it kept, so an id such as BBP-59 is one token. */
const TOKEN = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;
/** A token's words, split at its hyphens. */
const PART = /[\p{L}\p{N}]+/gu;

/** A word of text, and where it starts there. */
type Placed = { word: string; at: number };

/** Text's words where they stand: each issue id whole and uppercased, every other word of two or more letters or digits lowercased, stop words left out. */
function wordsAt(text: string): Placed[] {
  return [...text.matchAll(TOKEN)].flatMap(({ 0: token, index }) => {
    const id = token.toUpperCase();
    if (issueIdSchema.safeParse(id).success) return [{ word: id, at: index }];
    return [...token.matchAll(PART)].map((part) => ({ word: part[0].toLowerCase(), at: index + part.index })).filter(({ word }) => word.length >= 2 && !STOP_WORDS.has(word));
  });
}

const wordsOf = (text: string): string[] => wordsAt(text).map(({ word }) => word);

/** A query's terms, each once. */
function termsOf(query: string): Term[] {
  return [...new Set(wordsOf(query))].map((text) => ({ text, prefix: text.length >= 4 && !issueIdSchema.safeParse(text).success }));
}

const matches = (term: Term, word: string): boolean => word === term.text || (term.prefix && word.startsWith(term.text));

// ——— an issue's fields ———

/** Where a term matched, heaviest first. The first three are what an issue's search line shows. */
type Field = "id" | "title" | "headline" | "description" | "why";

const FIELD_WEIGHT: Record<Field, number> = { id: 5, title: 3, headline: 1, description: 1, why: 1 };

const SHOWN: ReadonlySet<Field> = new Set(["id", "title", "headline"]);

/** A line that says why, on one line, with its words where they stand. */
type Why = { line: string; words: readonly Placed[] };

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
  headline: readonly string[];
  description: readonly string[];
  why: readonly Why[];
};

function docOf(searchable: Searchable): Doc {
  const { view, record } = searchable.read;
  const { issue } = view;
  const decisions = searchable.decisions.map((decision) => ({ at: decision.at, text: decisionEntryText(decision) }));
  const summaries = record.map(({ handoff }) => ({ at: handoff.at, text: `${handoff.agentId}'s handoff (${handoff.status}): ${handoff.summary}` }));
  const why = [...decisions, ...summaries]
    .sort((a, b) => a.at - b.at)
    // why clipped to its own length: it only makes the line one line, so a quote's offsets are the line's.
    .map(({ text }) => clipped(text, text.length))
    .map((line) => ({ line, words: wordsAt(line) }));
  return { searchable, id: issue.id, title: wordsOf(issue.title), headline: wordsOf(headlineText(view)), description: wordsOf(issue.description), why };
}

/** Every word of the issue, once. */
const allWords = (doc: Doc): Set<string> => new Set([doc.id, ...doc.title, ...doc.headline, ...doc.description, ...doc.why.flatMap(({ words }) => words.map(({ word }) => word))]);

/** The heaviest field `term` matches in, or null. */
function fieldOf(doc: Doc, term: Term): Field | null {
  if (doc.id === term.text) return "id";
  const fields = [
    ["title", doc.title],
    ["headline", doc.headline],
    ["description", doc.description],
  ] as const;
  const field = fields.find(([, words]) => words.some((word) => matches(term, word)));
  if (field !== undefined) return field[0];
  return doc.why.some(({ words }) => words.some(({ word }) => matches(term, word))) ? "why" : null;
}

// ——— ranking ———

/** A term with how rare it is among the issues. */
type Weighed = Term & { weight: number };

/** A term an issue matched: the heaviest field it matched in, and the issue's words it matched. */
type Hit = { term: Weighed; field: Field; words: readonly string[] };

const hitsIn = (doc: Doc, terms: readonly Weighed[]): Hit[] => {
  const words = [...allWords(doc)];
  return terms.flatMap((term) => {
    const field = fieldOf(doc, term);
    return field === null ? [] : [{ term, field, words: words.filter((word) => matches(term, word)) }];
  });
};

/** Each term with how rare it is among the issues: BM25's idf, ln(1 + (N − n + 0.5) / (n + 0.5)), where n issues of N match it. */
const weighed = (terms: readonly Term[], docs: readonly Doc[]): Weighed[] =>
  terms.map((term) => {
    const n = docs.filter((doc) => fieldOf(doc, term) !== null).length;
    return { ...term, weight: Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) };
  });

const scoreOf = (hits: readonly Hit[]): number => hits.reduce((sum, { term, field }) => sum + term.weight * FIELD_WEIGHT[field], 0);

/**
 * How many distinct words the terms matched, each term and each word once: the fewer of the terms
 * and the words. why that is exact for "two or more", the only count relatedText asks: with two
 * terms matching two words between them, some two terms match two different words.
 */
const sharedWords = (hits: readonly Hit[]): number => Math.min(hits.length, new Set(hits.flatMap(({ words }) => words)).size);

// ——— why it matched ———

/** The longest quote of a line that says why. */
const MAX_QUOTE = 200;
/** How much of a line a quote keeps before the word it quotes the line for, when that word stands past MAX_QUOTE. */
const QUOTE_LEAD = 60;

/** The latest line that says why holding a term the issue's search line doesn't show, quoted around that term; null when there is none. */
function becauseOf(doc: Doc, hits: readonly Hit[]): string | null {
  const hidden = hits.filter(({ field }) => !SHOWN.has(field)).map(({ term }) => term);
  for (const { line, words } of [...doc.why].reverse()) {
    const found = words.find(({ word }) => hidden.some((term) => matches(term, word)));
    if (found !== undefined) return quoted(line, found);
  }
  return null;
}

/** `line` cut to MAX_QUOTE characters, keeping `word`: from its start when the word fits there, else from a little before the word, marked with an ellipsis. */
function quoted(line: string, { word, at }: Placed): string {
  if (at + word.length < MAX_QUOTE) return clipped(line, MAX_QUOTE);
  const start = line.lastIndexOf(" ", at - QUOTE_LEAD) + 1;
  return `…${clipped(line.slice(start), MAX_QUOTE - 1)}`;
}
