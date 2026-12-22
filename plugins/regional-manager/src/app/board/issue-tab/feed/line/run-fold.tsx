import "./run.css";
import { useId, useState } from "react";
import type { FeedAgents } from "../byline.tsx";
import { EntryLine } from "./entry-line.tsx";
import type { Run } from "./runs.ts";

type RunFoldProps = { run: Run; agents: FeedAgents; open: boolean; onToggle(): void };

export function RunFold({ run, agents, open, onToggle }: RunFoldProps) {
  const rowsId = useId();
  const latest = run.rows[run.rows.length - 1];
  return (
    <>
      <div className="rmi-run-head">
        <button type="button" className="rmi-run-press" aria-expanded={open} aria-controls={rowsId} onClick={onToggle}>
          {run.rows.length} updates
        </button>{" "}
        {!open && (
          <>
            <span aria-hidden>
              ·
            </span>{" "}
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
