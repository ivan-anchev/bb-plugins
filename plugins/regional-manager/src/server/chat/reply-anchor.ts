// Where the work thread opens on a reply (front-desk 11): a message the work thread shows, of the work
// turn the reply was written in, and only of that turn. The user's message that started the turn,
// when it was the user's, is anchored as the reply is posted (the relay reads it with
// requestOfTurn). A wake's is agent-only, which bb shows nobody, and so is a tool call (bb answers
// "Message not found" for either, seen live), so such a reply is anchored as its turn ends: on that
// turn's last words, or a message of the user's steered into it. A turn that showed neither leaves
// its reply unanchored, which opens the work thread at its end: an earlier turn's message is no
// part of how the reply was made. As a reply is anchored, the read of the message holding its note
// is refreshed (its own, or the 0.61 to 0.65 message it joined as a row), so its row offers the
// action without a reload.
import type { PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../error-text.ts";
import type { Store } from "../store/store.ts";
import { isShown, wordsOf, type WorkEventsBb } from "./work-events.ts";

/** What a search for a reply's anchor came to: its turn still runs; or it ended, and the message shown by then, or none (final). */
type Search = { kind: "pending" } | { kind: "found"; seq: number } | { kind: "none" };

export function replyAnchors(bb: WorkEventsBb & { log: Pick<PluginLogger, "warn"> }, store: Pick<Store, "unanchoredReplies" | "anchorReply" | "messageOf">, refreshNote: (id: string) => void) {
  /** Each work thread whose scan runs, and whether a turn's end asked for one more pass while it did. */
  const scans = new Map<string, { again: boolean }>();

  /**
   * The last message the work thread shows in the work turn at `turnSeq`, between its start and its
   * end: an agent message with words, or a request of the user's steered into it; pending while the
   * turn runs; none when neither is among the last page of each before its end.
   */
  async function lastShown(workThreadId: string, turnSeq: number): Promise<Search> {
    const [end] = await bb.sdk.threads.events.list({ threadId: workThreadId, types: ["turn/completed"], afterSeq: String(turnSeq), order: "asc", limit: "1" });
    if (end === undefined) return { kind: "pending" };
    const before = { threadId: workThreadId, afterSeq: String(turnSeq), beforeSeq: String(end.seq), order: "desc", limit: "100" } as const;
    const [items, requests] = await Promise.all([bb.sdk.threads.events.list({ ...before, types: ["item/completed"] }), bb.sdk.threads.events.list({ ...before, types: ["client/turn/requested"] })]);
    const shown = [items.find(({ data }) => wordsOf(data) !== null)?.seq, requests.find(({ data }) => isShown(data))?.seq].filter((seq) => seq !== undefined);
    return shown.length === 0 ? { kind: "none" } : { kind: "found", seq: Math.max(...shown) };
  }

  /** One pass: each reply still to anchor whose turn has ended is anchored, its read refreshed, or settled with none; one whose turn runs waits for a later end. */
  async function scan(workThreadId: string): Promise<void> {
    for (const { id, workTurnSeq } of store.unanchoredReplies(workThreadId)) {
      const search = await lastShown(workThreadId, workTurnSeq);
      if (search.kind === "pending") continue;
      store.anchorReply(id, search.kind === "found" ? search.seq : null);
      if (search.kind === "found") refreshNote(store.messageOf(id));
    }
  }

  return {
    /**
     * A turn of the work thread ended: each of its replies still to anchor whose turn has ended is
     * anchored on the last message shown by then. why every one, not the latest turn's: one whose
     * search failed (bb's events unread) or found its turn running is tried again at a later end.
     * why one scan at a time: an end announced while one runs asks it for one more pass, so a
     * busy work thread never reads the same events twice over in parallel. why a failed pass is
     * logged and the loop goes on: an end announced meanwhile still gets its pass.
     */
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
