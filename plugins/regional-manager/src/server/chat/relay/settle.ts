// Steps a chat's turn and shows the step (model/chat/chat-turn.ts decides; this file talks to bb).
// Every signal and the tick settle the chat one way: read bb's state of the work thread, step, and
// show the step. A read that fails changes nothing, and the next signal or the tick settles from
// bb's state then. As each work turn that read one of the user's messages ends with nobody speaking
// for it, the fallback posts a note (model/chat/note.ts): the lead sentence of its last words, the
// rest folded; or, when the manager's crew_reply in that turn was refused and none accepted, what it
// tried to send.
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

/** What a work turn that read the user's message and wrote no words leaves in the chat, or one whose words can't be read. */
const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";
/** A failure of the work thread with no chat turn open, with bb's reason. */
const failed = (reason: string): string => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;

export type Settling = ReturnType<typeof createSettling>;

export function createSettling(relay: RelayState, news: Pick<NewsOut, "sendClosing">) {
  const { bb, store } = relay;

  /** One step of the chat on `event`, shown. */
  const apply = (chat: Chat, event: ChatEvent): void => show(chat, step(relay.stateOf(chat), event), []);

  /**
   * Keeps the step's state, its refusal in the store too, and shows it, in order: the turn opening,
   * each fallback's note (one per fallback, kept already; null: no words, or too large to read), its
   * close; then a failure as a turn of its own.
   */
  function show(chat: Chat, next: ChatStep, fallbacks: readonly (Note | null)[]): void {
    const { state } = next;
    const held = relay.turnOf(chat);
    relay.keep(chat, next);
    const deltas: Delta[] = [
      ...(next.opened ? [{ kind: "turn.open" } as const] : []),
      ...fallbacks.flatMap((note) => (note === null ? said(newKey(), NO_WORDS) : saidNote(note))),
      ...(next.close === null ? [] : [boundary(next.close)]),
      // why a message, not bb's failure row: that row offers Continue, which re-submits the user's last message, answered long ago.
      ...(next.failure === null ? [] : [{ kind: "turn.open" } as const, ...said(newKey(), failed(next.failure)), { kind: "turn.boundary", status: "completed" } as const]),
    ];
    if (deltas.length > 0) relay.emit(chat.deskId, chat.threadId, deltas);
    // why with the close: the news written while the user's message was answered goes out after the answer.
    // why also as a card is left holding the turn: the user's part of it closed, and its news goes out above the card.
    if ((next.close !== null && !state.open) || (held === "reading" && holderOf(state) === "card")) news.sendClosing(chat);
  }

  /**
   * Settles the chat from bb's state of its work thread now: reads it, steps, reads the last words
   * of each work turn that ended with nobody speaking for it, and shows the step. why every signal
   * and the tick come here: a read that throws changes nothing, and the next one runs the same
   * code on bb's state then, so a missed or failed signal is never lost. `announced`: the reason
   * bb gave as it announced a failure (thread.failed). Answers bb's refusal of each row it gave up
   * on that it couldn't take out of the work thread's queue.
   */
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

  /**
   * What the chat shows for a work turn that ended with no reply, as a note opening the work thread
   * on that turn: the reply it tried to send, refused, at the user's message the turn read; else its
   * last words, at those words; null: it wrote no words, or too many for bb to read.
   */
  async function fallbackOf(chat: Chat, fallback: Fallback): Promise<Anchored | null> {
    if (fallback.tried !== null) return { note: noteOf(chat, noteOfRefused(fallback.tried)), anchorSeq: fallback.request };
    const words = await lastWords(bb, chat.workThreadId, fallback).catch(tooLargeWords(chat));
    return words === null ? null : { note: noteOf(chat, fallbackNote(words.text)), anchorSeq: words.seq };
  }

  /** A turn's last words bb refuses to read as too large (413) give none, logged: they never will read. Any other failure is thrown, for the next settle to read again. */
  const tooLargeWords =
    (chat: Chat) =>
    (error: unknown): null => {
      if (!tooLargeSchema.safeParse(error).success) throw error;
      bb.log.warn(`Could not read the last words of a turn of ${chat.workThreadId}, too large for bb to answer; the chat says it ended without a reply: ${messageOf(error)}`);
      return null;
    };

  /** A message bb gave up sending is taken out of the work thread's queue, where it would never run; bb's refusal, logged (null: taken out). */
  const takeOut = (chat: Chat, id: QueuedMessageId): Promise<string | null> =>
    bb.sdk.threads.queuedMessages.delete({ threadId: chat.workThreadId, queuedMessageId: id }).then(
      () => null,
      (error: unknown) => {
        bb.log.warn(`Could not take the failed message ${id} out of the queue of ${chat.workThreadId}; it stays there, failed: ${messageOf(error)}`);
        return messageOf(error);
      },
    );

  /** Settles the manager's chat while it holds the path, unwaited for; a chat it couldn't settle is left for the tick. */
  const settleUnwaited = (chatThreadId: string, id: CoordinatorId, announced: string | null): void =>
    relay.leftForTick(chatThreadId, relay.withChat(id, async (chat) => void (await settle(chat, announced)), undefined));

  return { apply, settle, settleUnwaited };
}

/** bb's refusal of an answer past its size cap (THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT, bb 0.52). */
const tooLargeSchema = z.object({ status: z.literal(413) });
