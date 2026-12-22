import { isCard, shownIn, timeOf, type CardEntry, type Entry, type Filter, type RowEntry } from "../../../../../model/feed/entry.ts";

type Keyed<E extends Entry> = { key: string; entry: E };

export type Run = { key: string; rows: readonly [Keyed<RowEntry>, Keyed<RowEntry>, ...Keyed<RowEntry>[]] };

export type Item = ({ kind: "card" } & Keyed<CardEntry>) | ({ kind: "row" } & Keyed<RowEntry>) | ({ kind: "run" } & Run);

export function activityOf(entries: readonly Entry[], filter: Filter): Item[] {
  return keyedIn(entries.filter((entry) => shownIn(filter, entry))).reduce<Item[]>(
    (items, { key, entry }) => (isCard(entry) ? [...items, { kind: "card", key, entry }] : withRow(items, { key, entry })),
    [],
  );
}

function withRow(items: readonly Item[], row: Keyed<RowEntry>): Item[] {
  const last = items.at(-1);
  const before = items.slice(0, -1);
  if (last?.kind === "row") return [...before, { kind: "run", key: last.key, rows: [{ key: last.key, entry: last.entry }, row] }];
  if (last?.kind === "run") return [...before, { ...last, rows: [...last.rows, row] }];
  return [...items, { kind: "row", ...row }];
}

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

function ownKeyOf(entry: Entry): string | null {
  if (entry.kind === "round") return entry.round.key;
  if (entry.kind === "comment") return entry.comment.id;
  if (entry.kind === "decision" && entry.decision.kind === "asked") return entry.decision.id;
  return null;
}
