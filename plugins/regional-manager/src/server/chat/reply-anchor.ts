import type { PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../error-text.ts";
import type { Store } from "../store/store.ts";
import { isShown, wordsOf, type WorkEventsBb } from "./work-events.ts";

type Search = { kind: "pending" } | { kind: "found"; seq: number } | { kind: "none" };

export function replyAnchors(bb: WorkEventsBb & { log: Pick<PluginLogger, "warn"> }, store: Pick<Store, "unanchoredReplies" | "anchorReply" | "messageOf">, refreshNote: (id: string) => void) {
  const scans = new Map<string, { again: boolean }>();

  async function lastShown(workThreadId: string, turnSeq: number): Promise<Search> {
    const [end] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["turn/completed"], afterSeq: String(turnSeq), order: "asc", limit: "1" });
    if (end === undefined) return { kind: "pending" };
    const before = { threadId: workThreadId, afterSeq: String(turnSeq), beforeSeq: String(end.seq), order: "desc", limit: "100" } as const;
    const [items, requests] = await Promise.all([bb.sdk.threads.events.list({ ...before, types: ["item/completed"] }), bb.sdk.threads.events.list({ ...before, types: ["client/turn/requested"] })]);
    const shown = [items.find(({ data }) => wordsOf(data) !== null)?.seq, requests.find(({ data }) => isShown(data))?.seq].filter((seq) => seq !== undefined);
    return shown.length === 0 ? { kind: "none" } : { kind: "found", seq: Math.max(...shown) };
  }

  async function scan(workThreadId: string): Promise<void> {
    for (const { id, workTurnSeq } of store.unanchoredReplies(workThreadId)) {
      const search = await lastShown(workThreadId, workTurnSeq);
      if (search.kind === "pending") continue;
      store.anchorReply(id, search.kind === "found" ? search.seq : null);
      if (search.kind === "found") refreshNote(store.messageOf(id));
    }
  }

  return {
    async atTurnEnd(workThreadId: string): Promise<void> {
      const running = scans.get(workThreadId);
      if (running !== undefined) return void (running.again = true);
      const state = { again: true };
      scans.set(workThreadId, state);
      while (state.again) {
        state.again = false;
        await scan(workThreadId).catch((error: unknown) => bb.log.warn(`Could not anchor the replies of ${workThreadId}; a later turn's end tries again: ${messageOf(error)}`));
      }
      scans.delete(workThreadId);
    },
  };
}
