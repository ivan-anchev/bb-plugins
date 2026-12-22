import { z } from "zod";
import { messageOf } from "../../../error-text.ts";
import { holderOf, step, type ChatEvent, type ChatStep, type Fallback, type QueuedMessageId } from "../../../model/chat/chat-turn.ts";
import { fallbackNote, noteOfRefused, type Note } from "../../../model/chat/note.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import type { Anchored } from "../../store/chat/note-store.ts";
import { lastWords, readWork } from "../work-events.ts";
import type { NewsOut } from "./news.ts";
import { boundary, newKey, noteOf, said, saidNote, type Delta } from "./said.ts";
import type { RelayState } from "./state.ts";

const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";
const failed = (reason: string): string => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;

export type Settling = ReturnType<typeof createSettling>;

export function createSettling(relay: RelayState, news: Pick<NewsOut, "sendClosing">) {
  const { bb, store } = relay;

  const apply = (chat: Chat, event: ChatEvent): void => show(chat, step(relay.stateOf(chat), event), []);

  function show(chat: Chat, next: ChatStep, fallbacks: readonly (Note | null)[]): void {
    const { state } = next;
    const held = relay.turnOf(chat);
    relay.keep(chat, next);
    const deltas: Delta[] = [
      ...(next.opened ? [{ kind: "turn.open" } as const] : []),
      ...fallbacks.flatMap((note) => (note === null ? said(newKey(), NO_WORDS) : saidNote(note))),
      ...(next.close === null ? [] : [boundary(next.close)]),
      ...(next.failure === null ? [] : [{ kind: "turn.open" } as const, ...said(newKey(), failed(next.failure)), { kind: "turn.boundary", status: "completed" } as const]),
    ];
    if (deltas.length > 0) relay.emit(chat.deskId, chat.threadId, deltas);
    if ((next.close !== null && !state.open) || (held === "reading" && holderOf(state) === "card")) news.sendClosing(chat);
  }

  async function settle(chat: Chat, announced: string | null): Promise<string[]> {
    const state = relay.stateOf(chat);
    const work = await readWork(bb, chat.workThreadId, state, announced);
    const next = step(state, { kind: "work", now: work });
    const fallbacks: (Anchored | null)[] = [];
    for (const fallback of next.fallbacks) fallbacks.push(await fallbackOf(chat, fallback));
    relay.signal.throwIfAborted();
    store.insertNotes(fallbacks.filter((kept) => kept !== null));
    show(chat, next, fallbacks.map((kept) => kept?.note ?? null));
    relay.settled(chat.threadId);
    const stuck: string[] = [];
    for (const { id } of work.gaveUp) {
      const refused = await takeOut(chat, id);
      if (refused !== null) stuck.push(refused);
    }
    return stuck;
  }

  async function fallbackOf(chat: Chat, fallback: Fallback): Promise<Anchored | null> {
    if (fallback.tried !== null) return { note: noteOf(chat, noteOfRefused(fallback.tried)), anchorSeq: fallback.request };
    const words = await lastWords(bb, chat.workThreadId, fallback).catch(tooLargeWords(chat));
    return words === null ? null : { note: noteOf(chat, fallbackNote(words.text)), anchorSeq: words.seq };
  }

  const tooLargeWords =
    (chat: Chat) =>
    (error: unknown): null => {
      if (!tooLargeSchema.safeParse(error).success) throw error;
      bb.log.warn(`Could not read the last words of a turn of ${chat.workThreadId}, too large for bb to answer; the chat says it ended without a reply: ${messageOf(error)}`);
      return null;
    };

  const takeOut = (chat: Chat, id: QueuedMessageId): Promise<string | null> =>
    bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId: id }).then(
      () => null,
      (error: unknown) => {
        bb.log.warn(`Could not take the failed message ${id} out of the queue of ${chat.workThreadId}; it stays there, failed: ${messageOf(error)}`);
        return messageOf(error);
      },
    );

  const settleUnwaited = (chatThreadId: string, id: CoordinatorId, announced: string | null): void =>
    relay.leftForTick(chatThreadId, relay.withChat(id, async (chat) => void (await settle(chat, announced)), undefined));

  return { apply, settle, settleUnwaited };
}

const tooLargeSchema = z.object({ status: z.literal(413) });
