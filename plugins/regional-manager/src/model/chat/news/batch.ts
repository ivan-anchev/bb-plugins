// A batch: the news one chat message carries, and how it reads. Pure. The relay posts it
// (server/chat/reply/news.ts), and the plugin's rm-notes directive draws its rows (app/chat/notes.tsx).
//
// How a batch reads, top to bottom:
//   1. A first paragraph: one note's own summary; for several, the manager's line over all of them,
//      the unreadSummary of the first row's note, which it had to write (delivery.ts lineNeeded).
//      bb's push and Activity Sidebar's line read this paragraph.
//   2. One `::rm-notes{ids="…"}` line, which the directive draws as a line of facts (`3 updates ·
//      14:10 to 15:38`, or one note's time), then one row per subject: its latest update, and the
//      ones it replaced under Earlier. One note keeps the look of a reply: its picture and its Details row.
//
// "Replaced" is derived here, from subjects and times, and never stored: within one message, a later
// update on a subject replaces an earlier one in its row. A sent message never changes.
import { NOTES_DIRECTIVE, visibleText, type News } from "../note.ts";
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
  const oldest = notes.reduce((first, note) => (note.at < first.at ? note : first));
  const [first, ...rest] = rows(notes);
  const ids = [first, ...rest].flatMap(({ latest, earlier }) => [latest, ...earlier].map(({ id }) => id));
  // why the first row's note: rows put what needs the user first, and its note, written last, carries the line over the rest.
  const lead = first.latest;
  return { key: `news-${oldest.id}`, markdown: `${notes.length === 1 ? lead.summary : (lead.unreadSummary ?? lead.summary)}\n\n::${NOTES_DIRECTIVE}{ids="${ids.join(",")}"}` };
}

/**
 * One row per subject, case set aside: rows with a now update first, then newest first. A note with
 * no subject is a row of its own, and is never replaced.
 */
export function rows(notes: readonly [News, ...News[]]): [Row, ...Row[]];
export function rows(notes: readonly News[]): Row[];
export function rows(notes: readonly News[]): Row[] {
  const bySubject = new Map<string, Row>();
  for (const note of [...notes].sort(newestFirst)) {
    const key = note.about === null ? note.id : `about:${subjectKey(note.about)}`;
    const row = bySubject.get(key);
    bySubject.set(key, row === undefined ? { latest: note, earlier: [] } : { ...row, earlier: [...row.earlier, note] });
  }
  return [...bySubject.values()].sort((a, b) => rank(a) - rank(b) || newestFirst(a.latest, b.latest));
}

/** A batch's facts: how many updates it holds, and when the oldest and the newest were written. */
export function span(notes: readonly [{ at: number }, ...{ at: number }[]]): { count: number; from: number; to: number } {
  const times = notes.map(({ at }) => at);
  return { count: notes.length, from: Math.min(...times), to: Math.max(...times) };
}

/**
 * What the manager is shown of its news the user hasn't read, so it writes its line from a list,
 * not from memory: a line per row, oldest first, the sent rows before the waiting ones, each with its
 * subject, its time, how many it replaced, whether it was sent or waits, and its summary as shown.
 */
export function unreadList({ sent, waiting }: { sent: readonly News[]; waiting: readonly News[] }): string[] {
  const listed = (how: "sent" | "waiting") => (row: Row) => {
    const { latest, earlier } = row;
    const subject = latest.about === null ? "" : `${subjectText(latest.about)}, `;
    const replaced = earlier.length === 0 ? "" : ` (${earlier.length} earlier)`;
    return `- ${subject}${clockOf(latest.at)}${replaced}, ${how}${latest.urgency === "now" ? ", now" : ""}: ${visibleText(latest.summary)}`;
  };
  return [...oldestFirst(rows(sent)).map(listed("sent")), ...oldestFirst(rows(waiting)).map(listed("waiting"))];
}

// ------------------------------------------------------------------ layer 2

const newestFirst = (a: News, b: News): number => b.at - a.at;
const rank = ({ latest, earlier }: Row): number => ([latest, ...earlier].some(({ urgency }) => urgency === "now") ? 0 : 1);
const oldestFirst = (list: readonly Row[]): Row[] => [...list].sort((a, b) => a.latest.at - b.latest.at);

/** A time as the manager reads every other: UTC, to the minute, as in 2026-12-18T14:14Z. */
const clockOf = (at: number): string => `${new Date(at).toISOString().slice(0, 16)}Z`;
