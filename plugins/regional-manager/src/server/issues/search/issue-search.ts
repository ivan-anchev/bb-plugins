import { decisionEntryText, type IssueDecision } from "../../../model/decision.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { headlineText } from "../../../model/issue/status.ts";
import { clipped } from "../../../model/one-line.ts";
import type { IssueRead } from "../views/issue-facts.ts";

export type Searchable = { read: IssueRead; decisions: readonly IssueDecision[] };

export type Found = { searchable: Searchable; because: string | null; shared: number };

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

type Term = { text: string; prefix: boolean };

const STOP_WORDS = new Set(["an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it", "its", "no", "not", "of", "on", "or", "the", "to", "with"]);

const TOKEN = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;
const PART = /[\p{L}\p{N}]+/gu;

type Placed = { word: string; at: number };

function wordsAt(text: string): Placed[] {
  return [...text.matchAll(TOKEN)].flatMap(({ 0: token, index }) => {
    const id = token.toUpperCase();
    if (issueIdSchema.safeParse(id).success) return [{ word: id, at: index }];
    return [...token.matchAll(PART)].map((part) => ({ word: part[0].toLowerCase(), at: index + part.index })).filter(({ word }) => word.length >= 2 && !STOP_WORDS.has(word));
  });
}

const wordsOf = (text: string): string[] => wordsAt(text).map(({ word }) => word);

function termsOf(query: string): Term[] {
  return [...new Set(wordsOf(query))].map((text) => ({ text, prefix: text.length >= 4 && !issueIdSchema.safeParse(text).success }));
}

const matches = (term: Term, word: string): boolean => word === term.text || (term.prefix && word.startsWith(term.text));

type Field = "id" | "title" | "headline" | "description" | "why";

const FIELD_WEIGHT: Record<Field, number> = { id: 5, title: 3, headline: 1, description: 1, why: 1 };

const SHOWN: ReadonlySet<Field> = new Set(["id", "title", "headline"]);

type Why = { line: string; words: readonly Placed[] };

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
    .map(({ text }) => clipped(text, text.length))
    .map((line) => ({ line, words: wordsAt(line) }));
  return { searchable, id: issue.id, title: wordsOf(issue.title), headline: wordsOf(headlineText(view)), description: wordsOf(issue.description), why };
}

const allWords = (doc: Doc): Set<string> => new Set([doc.id, ...doc.title, ...doc.headline, ...doc.description, ...doc.why.flatMap(({ words }) => words.map(({ word }) => word))]);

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

type Weighed = Term & { weight: number };

type Hit = { term: Weighed; field: Field; words: readonly string[] };

const hitsIn = (doc: Doc, terms: readonly Weighed[]): Hit[] => {
  const words = [...allWords(doc)];
  return terms.flatMap((term) => {
    const field = fieldOf(doc, term);
    return field === null ? [] : [{ term, field, words: words.filter((word) => matches(term, word)) }];
  });
};

const weighed = (terms: readonly Term[], docs: readonly Doc[]): Weighed[] =>
  terms.map((term) => {
    const n = docs.filter((doc) => fieldOf(doc, term) !== null).length;
    return { ...term, weight: Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) };
  });

const scoreOf = (hits: readonly Hit[]): number => hits.reduce((sum, { term, field }) => sum + term.weight * FIELD_WEIGHT[field], 0);

const sharedWords = (hits: readonly Hit[]): number => Math.min(hits.length, new Set(hits.flatMap(({ words }) => words)).size);

const MAX_QUOTE = 200;
const QUOTE_LEAD = 60;

function becauseOf(doc: Doc, hits: readonly Hit[]): string | null {
  const hidden = hits.filter(({ field }) => !SHOWN.has(field)).map(({ term }) => term);
  for (const { line, words } of [...doc.why].reverse()) {
    const found = words.find(({ word }) => hidden.some((term) => matches(term, word)));
    if (found !== undefined) return quoted(line, found);
  }
  return null;
}

function quoted(line: string, { word, at }: Placed): string {
  if (at + word.length < MAX_QUOTE) return clipped(line, MAX_QUOTE);
  const start = line.lastIndexOf(" ", at - QUOTE_LEAD) + 1;
  return `…${clipped(line.slice(start), MAX_QUOTE - 1)}`;
}
