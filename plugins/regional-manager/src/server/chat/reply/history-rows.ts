// The rows of a news message the plugin posted before every update became a message of its own
// (0.61 to 0.65): news that joined a message the user hadn't read, and news an answer carried under
// it. Those messages stay in users' chats, and the chatNotes read draws them as they were drawn then,
// read-only: one row per subject. The plugin makes no new ones: every note is now a message of its
// own (reply/news.ts). Pure.
//
// "Replaced" is derived here, from subjects and times, and never stored: within one message, a later
// update on a subject replaces an earlier one in its row, and a pointer on it outranks them all.
import type { News } from "../../../model/chat/note.ts";
import { subjectKey } from "../../../model/chat/news/subject.ts";

/**
 * One subject's row: its latest update, and the updates on it that one replaced, newest first. A
 * pointer to a question on the subject leads it instead, so the row asks: `latest` is then the
 * newest pointer, and the subject's other notes, any written after it included, sit under Earlier.
 */
export type HistoryRow = { latest: News; earlier: readonly News[] };

/**
 * One row per subject, case set aside: rows a pointer to a question leads first, in the order asked,
 * then rows with a now update, then newest first. A note with no subject is a row of its own, and is
 * never replaced. `notes` come in the order they were kept: of two written at the same moment, the
 * one kept later is the newer.
 */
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

// ------------------------------------------------------------------ layer 2

/** Newest first among `notes`, given in the order they were kept: of two written at the same moment, the one kept later. */
const newerIn = (notes: readonly News[]) => (a: News, b: News): number => b.at - a.at || notes.indexOf(b) - notes.indexOf(a);

/** The row of one subject's notes, newest first: led by its newest pointer, if it has one, else by its newest note. */
const rowOf = (newestFirst: readonly [News, ...News[]]): HistoryRow => {
  const latest = newestFirst.find(({ asks }) => asks !== null) ?? newestFirst[0];
  return { latest, earlier: newestFirst.filter((note) => note !== latest) };
};

/** A row's place: a pointer's first, then a row with a now update, then the rest. */
const rank = ({ latest, earlier }: HistoryRow): number => {
  if (latest.asks !== null) return POINTER;
  return [latest, ...earlier].some(({ urgency }) => urgency === "now") ? 1 : 2;
};
const POINTER = 0;
