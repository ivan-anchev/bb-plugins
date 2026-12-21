// A batch: the news one chat message carries, and how it reads. Pure. The relay posts it
// (server/chat/reply/news.ts), and the plugin's rm-notes directive draws its rows (app/chat/notes.tsx).
//
// How a batch reads, top to bottom:
//   1. A first paragraph: its first update's summary, the oldest, which the message is kept under. A
//      now note and a pointer to a question (pointer.ts) each go out alone (delivery.ts), so they
//      lead their own. bb's push and Activity Sidebar's line read this paragraph, and bb can't edit
//      it, so it stays as posted, however many rows join.
//   2. One `::rm-notes{ids="…"}` line naming its updates, the first paragraph's first, which the
//      directive draws as a line of facts (`3 updates · 14:10 to 15:38`, or one note's time), then
//      one row per subject: its latest update, and the ones it replaced under Earlier, newest first.
//      A question's pointer leads its subject's row instead, first among rows, so the issue shows
//      once, asking, with the subject's news under Earlier. One note keeps the look of a reply: its
//      picture and its Details row.
// News that joins the message later (delivery.ts) is no part of its Markdown: the directive
// reads it from the store as it draws, so the message's rows and facts grow, and a lone note turns
// into a batch, its first update's row repeating the first paragraph, or under Earlier. News an answer carries goes in the
// answer's own message instead (answerCarrying): under the answer's summary and Details row, the
// same line of facts and a row per subject, one note too.
//
// "Replaced" is derived here, from subjects and times, and never stored: within one message, a later
// update on a subject replaces an earlier one in its row, and a pointer on it outranks them all.
import { NOTES_DIRECTIVE, visibleText, type News, type Note, type NoteId } from "../note.ts";
import { subjectKey, subjectText } from "./subject.ts";

/** A news message: the note it is kept under (its oldest), its item key in the chat, and its Markdown. */
export type Batch = { id: NoteId; key: string; markdown: string };

/**
 * One subject's row: its latest update, and the updates on it that one replaced, newest first. A
 * pointer to a question on the subject leads it instead, so the row asks: `latest` is then the
 * newest pointer, and the subject's other notes, any written after it included, sit under Earlier.
 */
type Row = { latest: News; earlier: readonly News[] };

/**
 * The message `notes` go out as, led by the oldest, oldest first in its directive. why led by the
 * oldest: rows that join later never change the paragraph, so a message reads from its first update
 * on, as it grew. why keyed by it: a retry after a crash between the emit and the store's write names
 * the same item, which bb maps back to the one it drew. why its id first: Show in work thread on the
 * message opens the turn that wrote its first paragraph (notes-rpc.ts).
 */
export function composed(notes: readonly [News, ...News[]]): Batch {
  // why `notes` in the order they were kept: of two written at the same moment, the one kept first is the older.
  const lead = notes.reduce((oldest, note) => (note.at < oldest.at ? note : oldest));
  const rest = notes.filter((note) => note !== lead).sort((a, b) => a.at - b.at);
  return { id: lead.id, key: `news-${lead.id}`, markdown: `${lead.summary}\n\n::${NOTES_DIRECTIVE}{ids="${[lead, ...rest].map(({ id }) => id).join(",")}"}` };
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
 * One row per subject, case set aside: rows a pointer to a question leads first, in the order asked,
 * then rows with a now update, then newest first. A note with no subject is a row of its own, and is
 * never replaced. `notes` come in the order they were kept: of two written at the same moment, the
 * one kept later is the newer.
 */
export function rows(notes: readonly [News, ...News[]]): [Row, ...Row[]];
export function rows(notes: readonly News[]): Row[];
export function rows(notes: readonly News[]): Row[] {
  const newer = newerIn(notes);
  const bySubject = new Map<string, [News, ...News[]]>();
  for (const note of [...notes].sort(newer)) {
    const key = note.about === null ? note.id : `about:${subjectKey(note.about)}`;
    const subject = bySubject.get(key);
    bySubject.set(key, subject === undefined ? [note] : [...subject, note]);
  }
  return [...bySubject.values()].map(rowOf).sort((a, b) => rank(a) - rank(b) || (rank(a) === POINTER ? -newer(a.latest, b.latest) : newer(a.latest, b.latest)));
}

/** A batch's facts: how many updates it holds, and when the oldest and the newest were written. */
export function span(notes: readonly [{ at: number }, ...{ at: number }[]]): { count: number; from: number; to: number } {
  const times = notes.map(({ at }) => at);
  return { count: notes.length, from: Math.min(...times), to: Math.max(...times) };
}

/**
 * What the manager is shown of its news the user hasn't read, so a later wake doesn't say it again:
 * a line per row, oldest first, the sent rows before the waiting ones, each with its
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

/** The row of one subject's notes, newest first: led by its newest pointer, if it has one, else by its newest note. */
const rowOf = (newestFirst: readonly [News, ...News[]]): Row => {
  const latest = newestFirst.find(({ asks }) => asks !== null) ?? newestFirst[0];
  return { latest, earlier: newestFirst.filter((note) => note !== latest) };
};

/** A row's place: a pointer's first, then a row with a now update, then the rest. */
const rank = ({ latest, earlier }: Row): number => {
  if (latest.asks !== null) return POINTER;
  return [latest, ...earlier].some(({ urgency }) => urgency === "now") ? 1 : 2;
};
const POINTER = 0;
const oldestFirst = (list: readonly Row[]): Row[] => [...list].sort((a, b) => a.latest.at - b.latest.at);

/** A time as the manager reads every other: UTC, to the minute, as in 2026-12-18T14:14Z. */
const clockOf = (at: number): string => `${new Date(at).toISOString().slice(0, 16)}Z`;
