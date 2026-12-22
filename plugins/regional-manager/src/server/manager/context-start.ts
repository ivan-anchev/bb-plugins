import type { ContextStart } from "../../model/compaction/caught-up.ts";

type ContextStartType = "thread/identity" | "thread/compacted" | "thread/context/cleared";

const SESSION_START_COMPACTION_OR_CLEAR: [ContextStartType, ...ContextStartType[]] = ["thread/identity", "thread/compacted", "thread/context/cleared"];

export type ContextStartBb = {
  sdk: { threads: { events: { list(args: { threadId: string; types: [ContextStartType, ...ContextStartType[]]; order: "desc"; limit: string }): Promise<{ seq: number }[]> } } };
};

export async function contextStartOf(bb: ContextStartBb, threadId: string): Promise<ContextStart | null> {
  const [latest] = await bb.sdk.threads.events.list({ threadId, types: SESSION_START_COMPACTION_OR_CLEAR, order: "desc", limit: "1" });
  return latest === undefined ? null : { threadId, seq: latest.seq };
}
