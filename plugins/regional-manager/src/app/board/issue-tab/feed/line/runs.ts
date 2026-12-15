// An issue's Activity as the tab lays it out: the entries the filter shows, in the order they
// happened, each card (a round, a decision, a comment) on its own, and the quiet rows between two
// cards on their own when one, else folded together as a run (run-fold.tsx). Each item has a key that
// keeps it across reads, so what the reader opened stays open as new entries arrive.
import { isCard, shownIn, timeOf, type CardEntry, type Entry, type Filter, type RowEntry } from "../../../../../model/feed/entry.ts";

type Keyed<E extends Entry> = { key: string; entry: E };

/** Two or more quiet rows in a row, oldest first, keyed by its first: a run that grows at its end keeps its key. */
export type Run = { key: string; rows: readonly [Keyed<RowEntry>, Keyed<RowEntry>, ...Keyed<RowEntry>[]] };

export type Item = ({ kind: "card" } & Keyed<CardEntry>) | ({ kind: "row" } & Keyed<RowEntry>) | ({ kind: "run" } & Run);

/** The entries `filter` shows, laid out as cards, single rows and runs of rows. */
export function activityOf(entries: readonly Entry[], filter: Filter): Item[] {
  return keyedIn(entries.filter((entry) => shownIn(filter, entry))).reduce<Item[]>(
    (items, { key, entry }) => (isCard(entry) ? [...items, { kind: "card", key, entry }] : withRow(items, { key, entry })),
    [],
  );
}

/** The items with `row` after them: on its own after a card, else joining the row or the run before it. */
function withRow(items: readonly Item[], row: Keyed<RowEntry>): Item[] {
  const last = items.at(-1);
  const before = items.slice(0, -1);
  if (last?.kind === "row") return [...before, { kind: "run", key: last.key, rows: [{ key: last.key, entry: last.entry }, row] }];
  if (last?.kind === "run") return [...before, { ...last, rows: [...last.rows, row] }];
  return [...items, { kind: "row", ...row }];
}

/**
 * Each entry with a key that keeps it across reads: a round's, a question's or a comment's own id;
 * anything else its kind and when it happened, numbered after the first of its kind at that moment.
 * why not its place: an entry placed before it would move it, and a run with it would fold again.
 */
function keyedIn(entries: readonly Entry[]): Keyed<Entry>[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const own = ownKeyOf(entry);
    if (own !== null) return { key: own, entry };
    const moment = `${entry.kind}-${timeOf(entry)}`;
    const earlier = seen.get(moment) ?? 0;
    seen.set(moment, earlier + 1);
    return { key: earlier === 0 ? moment : `${moment}-${earlier}`, entry };
  });
}

/** A round's, a question's or a comment's own id; null for an entry with none. */
function ownKeyOf(entry: Entry): string | null {
  if (entry.kind === "round") return entry.round.key;
  if (entry.kind === "comment") return entry.comment.id;
  if (entry.kind === "decision" && entry.decision.kind === "asked") return entry.decision.id;
  return null;
}
