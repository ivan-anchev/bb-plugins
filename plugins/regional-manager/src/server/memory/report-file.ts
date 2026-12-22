import type { Handoff } from "../../model/agent/handoff.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import { memoryFileSchema, type MemoryFile, type MemoryText } from "../../model/memory-file.ts";
import type { Memory } from "./memory-files.ts";

const REPORTS_DIR = "reports/";

export const reportFileOf = (issueId: IssueId): MemoryFile => memoryFileSchema.parse(`${REPORTS_DIR}${issueId}.md`);

export const isReportFile = (file: MemoryFile): boolean => file.startsWith(REPORTS_DIR);

export function storeReport<T>(files: Pick<Memory, "read" | "write" | "remove">, issueId: IssueId, earlier: readonly Handoff[], report: string, commit: (file: MemoryFile) => T): T {
  const content = fileText(report);
  const { file, before } = placeOf(files, issueId, earlier);
  try {
    if (files.write(file, content, before?.version ?? null).outcome === "conflict") throw new Error(`${file} changed on disk as the report was saved there. Try again.`);
    return commit(file);
  } catch (error) {
    putBack(files, file, content, before);
    throw error;
  }
}

function placeOf(files: Pick<Memory, "read">, issueId: IssueId, earlier: readonly Handoff[]): { file: MemoryFile; before: MemoryText | null } {
  const home = reportFileOf(issueId);
  const now = files.read(home).text;
  if (now === null || now.content === lastSaved(home, earlier)) return { file: home, before: now };
  for (let n = 2; ; n++) {
    const aside = memoryFileSchema.parse(`${REPORTS_DIR}${issueId}-${n}.md`);
    if (files.read(aside).text === null) return { file: aside, before: null };
  }
}

function putBack(files: Pick<Memory, "read" | "write" | "remove">, file: MemoryFile, content: string, before: MemoryText | null): void {
  const now = files.read(file).text;
  if (now === null || now.content !== content) return;
  if (before === null) files.remove(file, now.version);
  else files.write(file, before.content, now.version);
}

const fileText = (report: string): string => `${report}\n`;

function lastSaved(file: MemoryFile, handoffs: readonly Handoff[]): string | null {
  const saved = handoffs.flatMap((handoff) => (handoff.status === "done" && handoff.delivery.kind === "report" && handoff.delivery.file === file ? [handoff.delivery.report] : [])).at(-1);
  return saved === undefined ? null : fileText(saved);
}
