import { messageOf } from "../../error-text.ts";

type ListArgs = { threadIds: string[]; includeHidden: true; limit: number };

export type ListBb<Thread> = { sdk: { threads: { list(args: ListArgs): Promise<Thread[]> } } };

export type TurnsBb = {
  sdk: { threads: { events: { list(args: { threadId: string; types: ["turn/started"]; order: "desc"; limit: string }): Promise<{ seq: number }[]> } } };
};

const IDS_PER_LIST = 200;

type ListableThread = { id: string; archivedAt: number | null; deletedAt: number | null };

export async function listedThreads<Thread extends ListableThread>(bb: ListBb<Thread>, threadIds: string[]): Promise<Map<string, Thread>> {
  const threads = await threadsById(bb, threadIds);
  return new Map([...threads].filter(([, thread]) => isLive(thread)));
}

export const isLive = (thread: ListableThread): boolean => thread.archivedAt === null && thread.deletedAt === null;

export async function threadsById<Thread extends { id: string }>(bb: ListBb<Thread>, threadIds: string[]): Promise<Map<string, Thread>> {
  const threads = new Map<string, Thread>();
  for (let start = 0; start < threadIds.length; start += IDS_PER_LIST) {
    const threadIdsOfPage = threadIds.slice(start, start + IDS_PER_LIST);
    for (const thread of await bb.sdk.threads.list({ threadIds: threadIdsOfPage, includeHidden: true, limit: IDS_PER_LIST })) threads.set(thread.id, thread);
  }
  return threads;
}

export async function latestTurnSeq(bb: TurnsBb, threadId: string): Promise<number | null> {
  const [latest] = await bb.sdk.threads.events.list({ threadId, types: ["turn/started"], order: "desc", limit: "1" });
  return latest?.seq ?? null;
}

export type TurnEndsBb = {
  sdk: { threads: { events: { list(args: { threadId: string; types: ["turn/completed"]; afterSeq: string; order: "asc"; limit: string }): Promise<{ seq: number }[]> } } };
};

export async function endedSince(bb: TurnEndsBb, threadId: string, turnSeq: number): Promise<boolean> {
  const ends = await bb.sdk.threads.events.list({ threadId, types: ["turn/completed"], afterSeq: String(turnSeq), order: "asc", limit: "1" });
  return ends.length > 0;
}

export type StopBb = ListBb<StoppableThread> & { sdk: { threads: { stop(args: { threadId: string }): Promise<unknown> } } };

type StoppableThread = ListableThread & { status: string };

type Stopped = { stopped: string[]; unstopped: { threadId: string; why: string }[] };

export async function stopThreads(bb: StopBb, threadIds: readonly string[]): Promise<Stopped> {
  const threads = [...(await listedThreads(bb, [...threadIds])).values()];
  const stops = await Promise.all(
    threads.map(async ({ id: threadId }) => {
      try {
        await bb.sdk.threads.stop({ threadId });
        const thread = (await threadsById(bb, [threadId])).get(threadId);
        return thread !== undefined && isRunning(thread) ? { threadId, why: `is still ${thread.status}` } : null;
      } catch (error) {
        return { threadId, why: `couldn't be confirmed stopped: bb answered ${messageOf(error)}` };
      }
    }),
  );
  return { stopped: threads.filter((thread, i) => stops[i] === null && isRunning(thread)).map(({ id }) => id), unstopped: stops.filter((stop) => stop !== null) };
}

export const isRunning = (thread: StoppableThread): boolean => isLive(thread) && thread.status !== "idle" && thread.status !== "error";
