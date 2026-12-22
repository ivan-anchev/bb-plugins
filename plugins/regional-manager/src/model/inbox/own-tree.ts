import type { InboxEvent } from "./inbox-event.ts";

export type OwnTreeEvent = Extract<InboxEvent, { kind: "coordinator-edited-files" | "coordinator-tree-clean" }>;

export const warnedFileCount = (last: OwnTreeEvent | null): number => (last?.kind === "coordinator-edited-files" ? last.fileCount : 0);

export function ownTreeEventAfter(last: OwnTreeEvent | null, fileCount: number): OwnTreeEvent | null {
  if (fileCount === warnedFileCount(last)) return null;
  return fileCount === 0 ? { kind: "coordinator-tree-clean" } : { kind: "coordinator-edited-files", fileCount };
}

export const filesText = (count: number): string => (count === 1 ? "1 file" : `${count} files`);
