import type { News } from "../../../model/chat/note.ts";
import { subjectKey } from "../../../model/chat/news/subject.ts";

export type HistoryRow = { latest: News; earlier: readonly News[] };

export function historyRows(notes: readonly [News, ...News[]]): [HistoryRow, ...HistoryRow[]];
export function historyRows(notes: readonly News[]): HistoryRow[] {
  const newer = newerIn(notes);
  const bySubject = new Map<string, [News, ...News[]]>();
  for (const note of [...notes].sort(newer)) {
    const key = note.about === null ? note.id : `about:${subjectKey(note.about)}`;
    const subject = bySubject.get(key);
    bySubject.set(key, subject === undefined ? [note] : [...subject, note]);
  }
  return [...bySubject.values()].map(rowOf).sort((a, b) => rank(a) - rank(b) || (rank(a) === POINTER ? -newer(a.latest, b.latest) : newer(a.latest, b.latest)));
}

const newerIn = (notes: readonly News[]) => (a: News, b: News): number => b.at - a.at || notes.indexOf(b) - notes.indexOf(a);

const rowOf = (newestFirst: readonly [News, ...News[]]): HistoryRow => {
  const latest = newestFirst.find(({ asks }) => asks !== null) ?? newestFirst[0];
  return { latest, earlier: newestFirst.filter((note) => note !== latest) };
};

const rank = ({ latest, earlier }: HistoryRow): number => {
  if (latest.asks !== null) return POINTER;
  return [latest, ...earlier].some(({ urgency }) => urgency === "now") ? 1 : 2;
};
const POINTER = 0;
