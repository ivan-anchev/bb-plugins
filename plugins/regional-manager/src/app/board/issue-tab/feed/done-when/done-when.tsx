// An issue's Done when, folded as its Brief is until the reader opens it. Its head keeps a square per
// round, its verdict on its criteria in sum, under the round's number; opened, each criterion shows
// whole, as Markdown, in one ink, with a square per round: that round's verdict on these words, on
// the criterion's earlier words as a ring, or none (model/feed/done-when.ts matches them by words and
// the rewordings the manager named).
// A square's popover says the rest (popovers.tsx). A research issue's questions list the same way,
// with no squares: nothing judges them.
import "./done-when.css";
import { useId, useState } from "react";
import { doneWhen, type Column, type DoneWhenRow } from "../../../../../model/feed/done-when.ts";
import type { Entry } from "../../../../../model/feed/entry.ts";
import type { IssueId } from "../../../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../../../model/role.ts";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { DiscloseGlyph } from "../../detail/disclose-glyph.tsx";
import { MarkPopover, markSays, RoundPopover, roundSays, type Where } from "./popovers.tsx";
import { Square } from "./square.tsx";
import { useSquarePopover, type SquareProps } from "./use-popover.ts";

/** `verified`: the issue is of a kind a verifier judges; else its criteria are questions its report answers. */
type DoneWhenProps = { coordinatorId: CoordinatorId; issueId: IssueId; verified: boolean; criteria: readonly string[]; entries: readonly Entry[] };

export function DoneWhen({ coordinatorId, issueId, verified, criteria, entries }: DoneWhenProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const popover = useSquarePopover();
  const { columns, rows } = doneWhen(criteria, entries);
  const where = { coordinatorId, issueId };
  return (
    <section className="rmi-part rmi-dw">
      <div className="rmi-dw-head">
        <h3 className="rmi-part-title">
          <button type="button" className="rmi-dw-toggle" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
            <DiscloseGlyph />
            {verified ? "Done when" : "Questions"}
          </button>
        </h3>
        {columns.length > 0 && <RoundSquares columns={columns} popover={popover} />}
      </div>
      <ol id={listId} className="rmi-dw-list" hidden={!open}>
        {open && rows.map((row, i) => <Criterion key={i} n={i + 1} row={row} columns={columns} popover={popover} where={where} />)}
      </ol>
    </section>
  );
}

type Popover = ReturnType<typeof useSquarePopover>;

/** Each round's number over its square, its verdict on its criteria in sum. */
function RoundSquares({ columns, popover }: { columns: readonly Column[]; popover: Popover }) {
  return (
    <div className="rmi-dw-strip" role="group" aria-label="Rounds">
      {columns.map((column, i) => (
        <div key={column.number} className="rmi-dw-column" data-latest={i === columns.length - 1 || undefined}>
          <span aria-hidden className="rmi-dw-number">
            {column.number}
          </span>
          <RoundSquare column={column} popover={popover(`round:${column.number}`)} />
        </div>
      ))}
    </div>
  );
}

function RoundSquare({ column, popover }: { column: Column; popover: SquareProps }) {
  const { name, look } = roundSays(column);
  return (
    <Square name={name} look={look} popover={popover} label={`Round ${column.number}`}>
      <RoundPopover column={column} />
    </Square>
  );
}

type CriterionProps = { n: number; row: DoneWhenRow; columns: readonly Column[]; popover: Popover; where: Where };

/** A criterion: its number, its words whole as Markdown, and its square per round. */
function Criterion({ n, row, columns, popover, where }: CriterionProps) {
  return (
    <li className="rmi-dw-row">
      <span className="rmi-dw-n">{n}</span>
      <div className="rmi-dw-text">
        <TabMarkdown text={row.criterion} />
      </div>
      {columns.length > 0 && (
        <div className="rmi-dw-strip" role="group" aria-label={`Criterion ${n} by round`}>
          {columns.map((column, i) => {
            const mark = row.marks[i];
            const { name, look } = markSays(mark, column.number);
            return (
              <div key={column.number} className="rmi-dw-column">
                <Square name={name} look={look} popover={popover(`${n}:${column.number}`)} label={`Criterion ${n}, round ${column.number}`}>
                  <MarkPopover where={where} column={column} mark={mark} />
                </Square>
              </div>
            );
          })}
        </div>
      )}
    </li>
  );
}
