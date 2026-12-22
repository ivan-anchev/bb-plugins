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

type CardPayload = Parameters<Host["requestInteraction"]>[0]["payload"];
type CardAnswer = Awaited<ReturnType<Host["requestInteraction"]>>;

type Said = { kind: "posted" | "sent" | "kept" | "already-said" | "no-chat" | "not-open" };

type ManagersNews = Extract<News, { asks: null }>;

export function createReplies(relay: RelayState, { apply, settle }: Pick<Settling, "apply" | "settle">, news: Pick<NewsOut, "chatNow" | "sendDue">, now: () => number) {
  const { bb, store } = relay;

  function reply(id: CoordinatorId, written: Written, files: readonly CopiedFile[]): Promise<Said> {
    return relay.withChat(
      id,
      async (chat): Promise<Said> => {
        if (!(await relay.hasProviderSession(chat))) return { kind: "not-open" };
        const workTurnSeq = await latestTurnSeq(bb, chat.workThreadId);
        if (workTurnSeq === null) throw new Error(`${chat.workThreadId} called crew_reply with no turn of its own listed.`);
        const { started, steered, readsUsers } = await requestsOfTurn(bb, chat.workThreadId, workTurnSeq, relay.stateOf(chat).retried);
        if (relay.isOpen(chat)) await settle(chat, null);
        const anchorSeq = started?.shown === true ? started.seq : null;
        const spoke: ChatEvent = { kind: "spoke", requests: [...(started === null ? [] : [started.seq]), ...steered] };
        if (relay.isOpen(chat) && readsUsers) return answered(chat, noteOf(chat, written), { workTurnSeq, anchorSeq, files }, spoke);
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

  function answered(chat: Chat, note: Note, turn: { workTurnSeq: number; anchorSeq: number | null; files: readonly CopiedFile[] }, spoke: ChatEvent): Said {
    if (!store.recordAnswer({ note, chat, ...turn, at: now() }, () => relay.emit(chat.deskId, chat.threadId, saidNote(note)))) return { kind: "already-said" };
    apply(chat, spoke);
    return { kind: "posted" };
  }

  const endedQuietly = (id: CoordinatorId): Promise<void> => relay.withChat(id, (chat) => ofWorkTurn(chat, (requests) => ({ kind: "spoke", requests })), undefined);

  const tried = (id: CoordinatorId, written: Written): Promise<void> => relay.withChat(id, (chat) => ofWorkTurn(chat, (requests) => ({ kind: "tried", requests, written })), undefined);

  async function ofWorkTurn(chat: Chat, event: (requests: readonly number[]) => ChatEvent): Promise<void> {
    const workTurnSeq = await latestTurnSeq(bb, chat.workThreadId);
    if (workTurnSeq === null) return;
    const { started, steered } = await requestsOfTurn(bb, chat.workThreadId, workTurnSeq, relay.stateOf(chat).retried);
    apply(chat, event([...(started === null ? [] : [started.seq]), ...steered]));
  }

  async function ask(id: CoordinatorId, context: Written | null, payload: CardPayload): Promise<CardAnswer | "set-aside" | "no-chat"> {
    const shown = await relay.withChat<Chat | "set-aside" | "no-chat">(
      id,
      async (chat) => {
        if (!(await relay.hasProviderSession(chat))) return "set-aside";
        const note = context === null ? null : noteOf(chat, context);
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

  const notice = (id: CoordinatorId, text: string): Promise<void> =>
    relay.withChat(id, (chat) => (relay.isOpen(chat) ? relay.emit(chat.deskId, chat.threadId, said(newKey(), text)) : relay.ownTurn(chat.deskId, chat.threadId, [], text)), undefined);

  return { reply, endedQuietly, tried, ask, notice };
}

const newsOf = (chat: Chat, written: Written, at: number): ManagersNews => ({ id: newNoteId(), coordinatorId: chat.coordinatorId, ...written, urgency: "news", at, about: null, asks: null });
