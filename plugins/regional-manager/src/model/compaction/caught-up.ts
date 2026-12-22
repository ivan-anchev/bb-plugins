import { z } from "zod";
import { memoryFileSchema, type MemoryFile } from "../memory-file.ts";

export type ContextCheck = { threadId: string; seq: number; unbroken: boolean };

const heldFileSchema = z.object({ file: memoryFileSchema, version: z.string() });
export type HeldFile = z.infer<typeof heldFileSchema>;

export const caughtUpSchema = z.object({ threadId: z.string(), seq: z.number().int(), whole: z.array(heldFileSchema) });
export type CaughtUp = z.infer<typeof caughtUpSchema>;

export type Held = ReadonlyMap<MemoryFile, string>;

export const checkedSince = (last: CaughtUp | null, threadId: string): number | null => (last?.threadId === threadId ? last.seq : null);

export function heldThrough(last: CaughtUp | null, check: ContextCheck | null): Held | null {
  if (last === null || check === null || !check.unbroken || last.threadId !== check.threadId) return null;
  return new Map(last.whole.map(({ file, version }) => [file, version]));
}

export const caughtUpIn = (check: ContextCheck | null, whole: readonly HeldFile[]): CaughtUp | null => (check === null ? null : { threadId: check.threadId, seq: check.seq, whole: [...whole] });
