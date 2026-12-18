// A batch: the news one chat message carries, and how it reads. Pure. The relay posts it
// (server/chat/reply/news.ts), and the plugin's rm-notes directive draws its rows (app/chat/notes.tsx).
//
// How a batch reads, top to bottom:
//   1. A first paragraph: one note's own summary; for several, the manager's line over all of them,
//      the newest unreadSummary among them (delivery.ts lineNeeded says when one is written), else
//      the first row's summary; with a pointer to a question among them (pointer.ts), the first
//      pointer's own line, as the plugin writes no line over the manager's news. bb's push and
//      Activity Sidebar's line read this paragraph.
//   2. One `::rm-notes{ids="…"}` line, which the directive draws as a line of facts (`3 updates ·
//      14:10 to 15:38`, or one note's time), then one row per subject: its latest update, and the
//      ones it replaced under Earlier. One note keeps the look of a reply: its picture and its Details row.
// News an answer carries goes in the answer's own message instead (answerCarrying): under the
// answer's summary and Details row, the same line of facts and a row per subject, one note too.
//
// "Replaced" is derived here, from subjects and times, and never stored: within one message, a later
// update on a subject replaces an earlier one in its row. A sent message never changes.
import { NOTES_DIRECTIVE, visibleText, type News, type Note, type NoteId } from "../note.ts";
import { subjectKey, subjectText } from "./subject.ts";

/** A news message: its item key in the chat, and its Markdown. */
export type Batch = { key: string; markdown: string };

/** One subject's row: its latest update, and the updates on it that one replaced, newest first. */
type Row = { latest: News; earlier: readonly News[] };

/**
 * The message `notes` go out as. why keyed by its oldest note: a retry after a crash between the
 * emit and the store's write names the same item, which bb maps back to the one it drew.
 */
export function composed(notes: readonly [News, ...News[]]): Batch {
  // why `notes` in the order they were kept: rows and the lead break a tie in time by it.
  const oldest = notes.reduce((first, note) => (note.at < first.at ? note : first));
  const [first, ...rest] = rows(notes);
  const lead = notes.length === 1 || first.latest.asks !== null ? first.latest.summary : (newestLine(notes) ?? first.latest.summary);
  return { key: `news-${oldest.id}`, markdown: `${lead}\n\n::${NOTES_DIRECTIVE}{ids="${idsOf([first, ...rest]).join(",")}"}` };
}

/**
 * The message of an answer that carries `news` under it (delivery.ts underAnswer): the answer's
 * summary as its first paragraph, then one directive line naming the answer, then each update, row
 * by row, which the directive draws as the answer's picture and Details row, then the news' facts and
 * its rows, one note or several. why the answer first: the message is its, so Show in work thread
 * opens at the turn that wrote it, and its summary is the push and the sidebar's line.
 */
export const answerCarrying = (answer: Pick<Note, "id" | "summary">, news: readonly [News, ...News[]]): string =>
  `${answer.summary}\n\n::${NOTES_DIRECTIVE}{ids="${[answer.id, ...idsOf(rows(news))].join(",")}"}`;

/**
 * One row per subject, case set aside: pointers to questions first, in the order asked, then rows
 * with a now update, then newest first. A note with no subject, and a pointer, is a row of its own,
 * and is never replaced. `notes` come in the order they were kept: of two written at the same
 * moment, the one kept later is the newer.
 */
export function rows(notes: readonly [News, ...News[]]): [Row, ...Row[]];
export function rows(notes: readonly News[]): Row[];
export function rows(notes: readonly News[]): Row[] {
  const newer = newerIn(notes);
  const bySubject = new Map<string, Row>();
  for (const note of [...notes].sort(newer)) {
    const key = note.about === null || note.asks !== null ? note.id : `about:${subjectKey(note.about)}`;
    const row = bySubject.get(key);
    bySubject.set(key, row === undefined ? { latest: note, earlier: [] } : { ...row, earlier: [...row.earlier, note] });
  }
  return [...bySubject.values()].sort((a, b) => rank(a) - rank(b) || (rank(a) === POINTER ? -newer(a.latest, b.latest) : newer(a.latest, b.latest)));
}

/** A batch's facts: how many updates it holds, and when the oldest and the newest were written. */
export function span(notes: readonly [{ at: number }, ...{ at: number }[]]): { count: number; from: number; to: number } {
  const times = notes.map(({ at }) => at);
  return { count: notes.length, from: Math.min(...times), to: Math.max(...times) };
}

/**
 * What the manager is shown of its news the user hasn't read, so it writes its line from a list,
 * not from memory: a line per row, oldest first, the sent rows before the waiting ones, each with its
 * subject, its time, whether it was sent or waits, and its summary as shown; under it, a line for
 * each update it replaced, newest first, with its time and summary.
 */
export function unreadList({ sent, waiting }: { sent: readonly News[]; waiting: readonly News[] }): string[] {
  const listed = (how: "sent" | "waiting") => ({ latest, earlier }: Row) => {
    const subject = latest.about === null ? "" : `${subjectText(latest.about)}, `;
    return [`- ${subject}${clockOf(latest.at)}, ${how}${nowMark(latest)}: ${visibleText(latest.summary)}`, ...earlier.map((note) => `  - earlier, ${clockOf(note.at)}${nowMark(note)}: ${visibleText(note.summary)}`)];
  };
  return [...oldestFirst(rows(sent)).flatMap(listed("sent")), ...oldestFirst(rows(waiting)).flatMap(listed("waiting"))];
}

// ------------------------------------------------------------------ layer 2

/** Newest first among `notes`, given in the order they were kept: of two written at the same moment, the one kept later. */
const newerIn = (notes: readonly News[]) => (a: News, b: News): number => b.at - a.at || notes.indexOf(b) - notes.indexOf(a);
/** The notes of `list`, row by row, each row's latest first, as a directive line names them. */
const idsOf = (list: readonly Row[]): NoteId[] => list.flatMap(({ latest, earlier }) => [latest, ...earlier].map(({ id }) => id));
const nowMark = (note: News): string => (note.urgency === "now" ? ", now" : "");

/**
 * The newest line the manager wrote over the notes, null: none wrote one. why the newest, not the
 * first row's: a now row comes first, but a note written after it saw it waiting, and its line covers it too.
 */
function newestLine(notes: readonly News[]): string | null {
  const lined = notes.filter((note) => note.unreadSummary !== null).sort(newerIn(notes));
  return lined[0]?.unreadSummary ?? null;
}
/** A row's place: a pointer's first, then a row with a now update, then the rest. */
const rank = ({ latest, earlier }: Row): number => {
  if (latest.asks !== null) return POINTER;
  return [latest, ...earlier].some(({ urgency }) => urgency === "now") ? 1 : 2;
};
const POINTER = 0;
const oldestFirst = (list: readonly Row[]): Row[] => [...list].sort((a, b) => a.latest.at - b.latest.at);

/** A time as the manager reads every other: UTC, to the minute, as in 2026-12-18T14:14Z. */
const clockOf = (at: number): string => `${new Date(at).toISOString().slice(0, 16)}Z`;
