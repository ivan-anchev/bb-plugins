// The manager's side of the chat, its tools: crew_reply answers the user's message in its open turn,
// or is news, a message of its own (relay/news.ts); crew_end_turn and a refused crew_reply tell the
// fallback what the work turn said; a question's card holds the chat's turn open until it settles.
import type { experimental_PluginServerBridgeHost as Host } from "@get-bb/plugin-sdk";
import { messageOf } from "../../../error-text.ts";
import type { ChatEvent } from "../../../model/chat/chat-turn.ts";
import { newNoteId, type News, type Note, type Written } from "../../../model/chat/note.ts";
import type { CopiedFile } from "../../../model/attachment.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { latestTurnSeq } from "../../agents/threads.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import { requestsOfTurn } from "../work-events.ts";
import type { NewsOut } from "./news.ts";
import { newKey, noteOf, said, saidNote } from "./said.ts";
import type { Settling } from "./settle.ts";
import type { RelayState } from "./state.ts";

/** A question's card as bb draws it, and the user's answer to it. */
type CardPayload = Parameters<Host["requestInteraction"]>[0]["payload"];
type CardAnswer = Awaited<ReturnType<Host["requestInteraction"]>>;

/**
 * What crew_reply came to: an answer posted in the user's turn; news sent as a message of its own,
 * or kept while a message of the user's is being answered. Or refused, as the work turn already
 * replied, the manager has no chat, or its chat isn't open yet.
 */
type Said = { kind: "posted" | "sent" | "kept" | "already-said" | "no-chat" | "not-open" };

/** News the manager wrote, not the plugin's pointer to a question. */
type ManagersNews = Extract<News, { asks: null }>;

export function createReplies(relay: RelayState, { apply, settle }: Pick<Settling, "apply" | "settle">, news: Pick<NewsOut, "chatNow" | "sendDue">, now: () => number) {
  const { bb, store } = relay;

  /**
   * crew_reply from the manager's work thread: one note per work turn, its images already copied in
   * (`files`), recorded with the work turn it was written in, which also refuses a second reply in
   * that turn. A work turn that read the user's message answers it, posted at once into the chat's
   * open turn as its summary and, when it has more, the directive line its Details row draws from
   * (note.ts messageMarkdown). Any other is news, a message of its own, kept and sent at once unless
   * a message of the user's is being answered (reply/news.ts).
   * why an open turn is settled first: an earlier message's work turn may have
   * ended unread, and its words come before this answer; a read that fails fails the call, which the
   * manager makes again. why the id is minted here: bb gives a tool call no id of its own.
   */
  function reply(id: CoordinatorId, written: Written, files: readonly CopiedFile[]): Promise<Said> {
    return relay.withChat(
      id,
      async (chat): Promise<Said> => {
        // why: bb drops what a desk emits into a thread that has no provider session, which a chat gets with its first turn.
        if (!(await relay.canShow(chat))) return { kind: "not-open" };
        const workTurnSeq = await latestTurnSeq(bb, chat.workThreadId);
        if (workTurnSeq === null) throw new Error(`${chat.workThreadId} called crew_reply with no turn of its own listed.`);
        const { started, steered, readsUsers } = await requestsOfTurn(bb, chat.workThreadId, workTurnSeq, relay.stateOf(chat).retried);
        if (relay.isOpen(chat)) await settle(chat, null);
        const anchorSeq = started?.shown === true ? started.seq : null;
        const spoke: ChatEvent = { kind: "spoke", requests: [...(started === null ? [] : [started.seq]), ...steered] };
        if (relay.isOpen(chat) && readsUsers) return answered(chat, noteOf(chat, written), { workTurnSeq, anchorSeq, files }, spoke);
        // why bb's state before the note is kept: a read that fails fails the call, and the manager's retry must not find the turn already replied.
        const { answering, caps } = await news.chatNow(chat);
        const note = newsOf(chat, written, now());
        if (!store.recordNote({ note, chat, workTurnSeq, anchorSeq, at: note.at, files })) return { kind: "already-said" };
        apply(chat, spoke);
        const sent = news.sendDue(chat, answering, caps);
        return { kind: sent.some(({ id: sentId }) => sentId === note.id) ? "sent" : "kept" };
      },
      { kind: "no-chat" },
    );
  }

  /**
   * Posts the manager's answer into the user's open turn, recorded as its work turn's reply. News
   * waiting goes out after it, each note a message of its own, as the turn closes. why recorded and
   * shown in one transaction: a show that throws leaves the reply unrecorded, so the manager's retry posts it.
   */
  function answered(chat: Chat, note: Note, turn: { workTurnSeq: number; anchorSeq: number | null; files: readonly CopiedFile[] }, spoke: ChatEvent): Said {
    if (!store.recordAnswer({ note, chat, ...turn, at: now() }, () => relay.emit(chat.deskId, chat.threadId, saidNote(note)))) return { kind: "already-said" };
    apply(chat, spoke);
    return { kind: "posted" };
  }

  /** crew_end_turn, or a question asked in the chat: the manager spoke for its turn without crew_reply, so that turn's words are never posted. */
  const endedQuietly = (id: CoordinatorId): Promise<void> => relay.withChat(id, (chat) => ofWorkTurn(chat, (requests) => ({ kind: "spoke", requests })), undefined);

  /** crew_reply refused what the manager wrote: if its turn ends with no reply accepted, the fallback posts this instead of the turn's last words. */
  const tried = (id: CoordinatorId, written: Written): Promise<void> => relay.withChat(id, (chat) => ofWorkTurn(chat, (requests) => ({ kind: "tried", requests, written })), undefined);

  /** Applies to the chat what the manager did in the work turn running now, `event` given the user's requests that turn read; nothing when it has no turn. */
  async function ofWorkTurn(chat: Chat, event: (requests: readonly number[]) => ChatEvent): Promise<void> {
    const workTurnSeq = await latestTurnSeq(bb, chat.workThreadId);
    if (workTurnSeq === null) return;
    const { started, steered } = await requestsOfTurn(bb, chat.workThreadId, workTurnSeq, relay.stateOf(chat).retried);
    apply(chat, event([...(started === null ? [] : [started.seq]), ...steered]));
  }

  /**
   * A question on no issue, in the manager's chat: its context (null: none) as a note, kept so its
   * Details row opens, then bb's card, which holds the chat's turn open, opening one when none is,
   * until it settles. Resolves with the user's answer; "set-aside" when bb rejected the card (Stop,
   * its Cancel, a reload), or the chat can't show it yet (it has no first turn, or its start's chat
   * no thread yet), when it shows as the chat opens; "no-chat" when the manager has none.
   */
  async function ask(id: CoordinatorId, context: Written | null, payload: CardPayload): Promise<CardAnswer | "set-aside" | "no-chat"> {
    const shown = await relay.withChat<Chat | "set-aside" | "no-chat">(
      id,
      async (chat) => {
        // why: bb drops what a desk emits into a thread that has no provider session, which a chat gets with its first turn.
        if (!(await relay.canShow(chat))) return "set-aside";
        const note = context === null ? null : noteOf(chat, context);
        // why no anchor: a question's context opens the work thread unanchored, as the plugin's own lines do.
        if (note !== null) store.insertNotes([{ note, anchorSeq: null }]);
        apply(chat, { kind: "card-shown" });
        if (note !== null) relay.emit(chat.deskId, chat.threadId, saidNote(note));
        return chat;
      },
      "no-chat",
    );
    if (typeof shown === "string") return shown;
    try {
      return await relay.hostOf(shown.deskId).requestInteraction({ threadId: shown.threadId, providerTurnId: null, payload });
    } catch (error) {
      bb.log.warn(`A question's card in the chat ${shown.threadId} was set aside; it stays under Needs you: ${messageOf(error)}`);
      return "set-aside";
    } finally {
      await relay.withChat(id, (chat) => apply(chat, { kind: "card-settled" }), undefined);
    }
  }

  /** Says `text` in the manager's chat: into its open turn, or a turn of its own, which bb shows unread and pushes. */
  const notice = (id: CoordinatorId, text: string): Promise<void> =>
    relay.withChat(id, (chat) => (relay.isOpen(chat) ? relay.emit(chat.deskId, chat.threadId, said(newKey(), text)) : relay.ownTurn(chat.deskId, chat.threadId, [], text)), undefined);

  return { reply, endedQuietly, tried, ask, notice };
}

/** News of what the manager wrote at `at`, under an id the plugin mints: plain news about nothing (note.ts). */
const newsOf = (chat: Chat, written: Written, at: number): ManagersNews => ({ id: newNoteId(), coordinatorId: chat.coordinatorId, ...written, urgency: "news", at, about: null, asks: null });
