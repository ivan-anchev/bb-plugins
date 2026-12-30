import "./changes.css";
import type { DiffStat } from "../../model/changes/diff-stat.ts";

export const changesWords = (stat: DiffStat): string => `${stat.additions} lines added, ${stat.deletions} removed, in ${filesWord(stat.fileCount)}`;

const filesWord = (count: number): string => (count === 1 ? "1 file" : `${count} files`);

export function DiffCounts({ stat }: { stat: DiffStat }) {
  return (
    <span className="rmi-changes-counts" role="img" aria-label={changesWords(stat)}>
      <span className="rmi-changes-added">+{stat.additions}</span>
      <span className="rmi-changes-removed">−{stat.deletions}</span>
      <span>{filesWord(stat.fileCount)}</span>
    </span>
  );
}
