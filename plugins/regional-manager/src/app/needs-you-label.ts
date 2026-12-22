import type { ExperimentalBadge } from "@get-bb/plugin-sdk/app";

export function needsYouBadge(boards: readonly number[]): ExperimentalBadge | null {
  const count = boards.reduce((sum, issues) => sum + issues, 0);
  if (count === 0) return null;
  return { count, tone: "critical", label: `${count} ${count === 1 ? "issue needs" : "issues need"} you` };
}
