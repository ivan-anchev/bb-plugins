// A batch: the news one chat message carries, and how it reads. Pure. The relay posts it
// (server/chat/reply/news.ts), and the plugin's rm-notes directive draws its rows (app/chat/notes.tsx).
//
// How a batch reads, top to bottom:
//   1. A first paragraph: its first row's summary, the now note's when it has one, else the newest's.
//      bb's push and Activity Sidebar's line read this paragraph.
//   2. One `::rm-notes{ids="…"}` line, which the directive draws as a line of facts (`3 updates ·
//      14:10 to 15:38`, or one note's time), then one row per note, each opening to its details. One
//      note keeps the look of a reply: its picture and its Details row.
import { NOTES_DIRECTIVE, type News } from "../note.ts";

/** A news message: its item key in the chat, and its Markdown. */
export type Batch = { key: string; markdown: string };

/**
 * The message `notes` go out as. why keyed by its oldest note: a retry after a crash between the
 * emit and the store's write names the same item, which bb maps back to the one it drew.
 */
export function composed(notes: readonly [News, ...News[]]): Batch {
  const lead = notes.reduce((first, note) => (inRowOrder(note, first) < 0 ? note : first));
  const oldest = notes.reduce((first, note) => (note.at < first.at ? note : first));
  return { key: `news-${oldest.id}`, markdown: `${lead.summary}\n\n::${NOTES_DIRECTIVE}{ids="${rows(notes).map(({ id }) => id).join(",")}"}` };
}

/** A batch's rows, one per note: now notes first, then newest first. */
export const rows = (notes: readonly News[]): News[] => [...notes].sort(inRowOrder);

/** A batch's facts: how many updates it holds, and when the oldest and the newest were written. */
export function span(notes: readonly [{ at: number }, ...{ at: number }[]]): { count: number; from: number; to: number } {
  const times = notes.map(({ at }) => at);
  return { count: notes.length, from: Math.min(...times), to: Math.max(...times) };
}

// ------------------------------------------------------------------ layer 2

const inRowOrder = (a: News, b: News): number => rank(a) - rank(b) || b.at - a.at;
const rank = (note: News): number => (note.urgency === "now" ? 0 : 1);
