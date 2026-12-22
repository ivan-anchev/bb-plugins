import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { messageOf } from "../../../error-text.ts";
import { newsMarkdown, type News } from "../../../model/chat/note.ts";
import { isClosed } from "../../../model/issue/relations.ts";
import type { IssueView } from "../../../model/issue/status.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { stillWaits } from "../../../model/verdict/rounds/cap.ts";
import type { CurrentViews } from "../../issues/views/current-views.ts";
import type { Chat } from "../../store/chat/chat-store.ts";
import { createNews, type Answering, type CapsJudged } from "../reply/news.ts";
import { messageArriving } from "../work-events.ts";
import { said } from "./said.ts";
import type { RelayState } from "./state.ts";

type Deps = {
  views: Pick<CurrentViews, "whileCurrent">;
  now(): number;
};

export type NewsOut = ReturnType<typeof createNewsOut>;

export function createNewsOut(relay: RelayState, { views, now }: Deps) {
  const { bb, store } = relay;
  const news = createNews({ pluginId: bb.pluginId, store, now });

  function sendClosing(chat: Chat): void {
    if (!store.owedPointers(chat.coordinatorId).some(({ cap }) => cap !== null)) return void sendDue(chat, false, true);
    const sending = relay.inTurn(chat.coordinatorId, async () => {
      const caps = await capsJudged(chat);
      if (store.chat(chat.coordinatorId)?.threadId !== chat.threadId) return;
      sendDue(chat, relay.turnOf(chat) === "reading", caps);
    });
    relay.leftForTick(chat.threadId, sending);
  }

  async function chatNow(chat: Chat): Promise<{ answering: Answering; caps: CapsJudged }> {
    const [arriving, caps] = await Promise.all([messageArriving(bb, chat.threadId), capsJudged(chat)]);
    return { answering: relay.turnOf(chat) === "reading" || (relay.turnOf(chat) === "none" && arriving), caps };
  }

  async function capsJudged(chat: Chat): Promise<CapsJudged> {
    const caps = store.owedPointers(chat.coordinatorId).filter(({ cap }) => cap !== null);
    if (caps.length === 0) return true;
    const lapsed = (current: readonly IssueView[]) => caps.filter((asked) => current.some(({ issue, status }) => issue.id === asked.issueId && !stillWaits(asked, isClosed(status))));
    const judged = await views.whileCurrent(chat.coordinatorId, (current) => store.dropPointers(chat.coordinatorId, lapsed(current).map(({ id }) => id)));
    return judged !== null;
  }

  const sendDue = (chat: Chat, answering: Answering, caps: CapsJudged): readonly News[] => news.send(chat, answering, caps, (note) => showNews(chat, note));

  function showNews(chat: Chat, note: News): void {
    const message = said({ providerItemId: `news-${note.id}` }, newsMarkdown(note));
    relay.emit(chat.deskId, chat.threadId, relay.isOpen(chat) ? message : [{ kind: "turn.open" }, ...message, { kind: "turn.boundary", status: "completed" }]);
  }

  const closeChat = (id: CoordinatorId, drop: () => void): Promise<void> =>
    relay.inTurn(id, async () => {
      const chat = store.chat(id);
      if (chat !== null) postWaiting(chat, await capsJudged(chat));
      drop();
    });

  function postWaiting(chat: Chat, caps: CapsJudged): void {
    try {
      news.flush(chat, caps, (note) => showNews(chat, note));
    } catch (error) {
      throw new Refusal({ code: "conflict", message: `The news waiting in its chat couldn't be posted there, so the chat stays on. Try again: ${messageOf(error)}` });
    }
  }

  const deliver = (id: CoordinatorId): Promise<void> =>
    relay.withChat(
      id,
      async (chat) => {
        const { answering, caps } = await chatNow(chat);
        sendDue(chat, answering, caps);
      },
      undefined,
    );

  return { sendClosing, chatNow, sendDue, closeChat, deliver };
}
