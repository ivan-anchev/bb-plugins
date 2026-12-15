// Two or more quiet rows in a row in an issue's Activity (runs.ts), folded to one: how many, then the
// latest as its own row draws it, so what happened last still reads at a glance. A press opens it to
// every row as it draws alone, and another folds it again. Whether a run is open is the reader's
// choice, kept by the feed across reads (useOpenRuns), so a run that grows stays as they left it.
import "./run.css";
import { useId, useState } from "react";
import { DiscloseGlyph } from "../../detail/disclose-glyph.tsx";
import type { FeedAgents } from "../byline.tsx";
import { EntryLine } from "./entry-line.tsx";
import type { Run } from "./runs.ts";

type RunFoldProps = { run: Run; agents: FeedAgents; open: boolean; onToggle(): void };

/**
 * why the whole row presses, not just its count: the row is one line, as a round's head is. The
 * latest row's own links and presses stay theirs (run.css), so the run's button holds none of them.
 */
export function RunFold({ run, agents, open, onToggle }: RunFoldProps) {
  const rowsId = useId();
  const latest = run.rows[run.rows.length - 1];
  return (
    <>
      <div className="rmi-run-head">
        <button type="button" className="rmi-run-press" aria-expanded={open} aria-controls={rowsId} onClick={onToggle}>
          <DiscloseGlyph />
          {run.rows.length} updates
        </button>{" "}
        {!open && (
          <>
            <span aria-hidden>
              ·
            </span>{" "}
            {/* why keyed by the latest row: a row that joins the run is a new preview, never one the reader opened before. */}
            <EntryLine key={latest.key} entry={latest.entry} agents={agents} />
          </>
        )}
      </div>
      <ol id={rowsId} className="rmi-run-rows" hidden={!open}>
        {open &&
          run.rows.map(({ key, entry }) => (
            <li key={key}>
              <EntryLine entry={entry} agents={agents} />
            </li>
          ))}
      </ol>
    </>
  );
}

/** The runs the reader opened, by key. why only their choices: a run nobody opened is folded, whatever a read brings. */
export function useOpenRuns(): { isOpen(run: Run): boolean; toggle(run: Run): void } {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  return {
    isOpen: (run) => opened.has(run.key),
    toggle: (run) =>
      setOpened((now) => {
        const next = new Set(now);
        if (!next.delete(run.key)) next.add(run.key);
        return next;
      }),
  };
}
