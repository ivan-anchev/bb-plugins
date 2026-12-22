import { z } from "zod";
import type { ContextCheck } from "../../model/compaction/caught-up.ts";

type ContextStartType = "thread/identity" | "thread/compacted" | "thread/context/cleared";

const SESSION_START_COMPACTION_OR_CLEAR: [ContextStartType, ...ContextStartType[]] = ["thread/identity", "thread/compacted", "thread/context/cleared"];

const PAGE = 100;
const MOST_PAGES = 10;

type Listed = Promise<{ seq: number; data: unknown }[]>;

export type ContextStartBb = {
  sdk: {
    threads: {
      events: {
        list(args: { threadId: string; types?: [ContextStartType, ...ContextStartType[]] | ["item/completed"]; afterSeq?: string; beforeSeq?: string; order: "asc" | "desc"; limit: string }): Listed;
      };
    };
  };
};

export async function contextCheck(bb: ContextStartBb, threadId: string, since: number | null): Promise<ContextCheck | null> {
  const [[latest], [started]] = await Promise.all([
    bb.sdk.threads.events.list({ threadId, order: "desc", limit: "1" }),
    bb.sdk.threads.events.list({ threadId, types: SESSION_START_COMPACTION_OR_CLEAR, order: "desc", limit: "1" }),
  ]);
  if (latest === undefined || started === undefined) return null;
  const unbroken = since !== null && started.seq <= since && !(await compactedBetween(bb, threadId, since, latest.seq));
  return { threadId, seq: latest.seq, unbroken };
}

async function compactedBetween(bb: ContextStartBb, threadId: string, since: number, through: number): Promise<boolean> {
  for (let after = since, pages = 0; pages < MOST_PAGES; pages++) {
    const items = await bb.sdk.threads.events.list({ threadId, types: ["item/completed"], afterSeq: String(after), beforeSeq: String(through + 1), order: "asc", limit: String(PAGE) });
    if (items.some(({ data }) => compactionSchema.safeParse(data).success)) return true;
    const last = items.at(-1);
    if (items.length < PAGE || last === undefined) return false;
    after = last.seq;
  }
  return true;
}

const compactionSchema = z.object({ item: z.object({ type: z.literal("contextCompaction") }) });
