import { z } from "zod";
import { memoryFileSchema, type MemoryFile } from "../memory-file.ts";

export type ContextStart = { threadId: string; seq: number };

const heldFileSchema = z.object({ file: memoryFileSchema, version: z.string() });
export type HeldFile = z.infer<typeof heldFileSchema>;

export const caughtUpSchema = z.object({ threadId: z.string(), contextStart: z.number().int(), whole: z.array(heldFileSchema) });
export type CaughtUp = z.infer<typeof caughtUpSchema>;

export type Held = ReadonlyMap<MemoryFile, string>;

export function heldSinceContextStart(last: CaughtUp | null, now: ContextStart | null): Held | null {
  if (last === null || now === null || last.threadId !== now.threadId || last.contextStart !== now.seq) return null;
  return new Map(last.whole.map(({ file, version }) => [file, version]));
}

export const caughtUpIn = (now: ContextStart | null, whole: readonly HeldFile[]): CaughtUp | null => (now === null ? null : { threadId: now.threadId, contextStart: now.seq, whole: [...whole] });
