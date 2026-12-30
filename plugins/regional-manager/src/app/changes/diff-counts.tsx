import "./changes.css";
import type { DiffStat } from "../../model/changes/diff-stat.ts";

type Lines = Pick<DiffStat, "additions" | "deletions">;

export const changesWords = (stat: DiffStat): string => `${linesWords(stat)}, in ${filesWord(stat.fileCount)}`;

const linesWords = ({ additions, deletions }: Lines): string => `${additions} lines added, ${deletions} removed`;

export const filesWord = (count: number): string => (count === 1 ? "1 file" : `${count} files`);

export function DiffCounts({ stat }: { stat: DiffStat }) {
  return (
    <span className="rmi-changes-counts" role="img" aria-label={changesWords(stat)}>
      <LineSpans lines={stat} />
      <span>{filesWord(stat.fileCount)}</span>
    </span>
  );
}

export function LineCounts({ lines }: { lines: Lines }) {
  return (
    <span className="rmi-changes-counts" role="img" aria-label={linesWords(lines)}>
      <LineSpans lines={lines} />
    </span>
  );
}

function LineSpans({ lines }: { lines: Lines }) {
  return (
    <>
      <span className="rmi-changes-added">+{lines.additions}</span>
      <span className="rmi-changes-removed">−{lines.deletions}</span>
    </>
  );
}
