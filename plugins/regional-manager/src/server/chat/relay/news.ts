// The chat's side of news: when the relay sends what waits (reply/news.ts decides what is due), and
// how each note shows, a message of its own. News goes out at once unless a message of the user's
// is being answered, then as that turn closes, on the tick, and all of it as the Chat switch goes off.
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
  /** The manager's issues as viewed now: a question at an issue's cap lapses as its issue closes, and its pointer with it. */
  views: Pick<CurrentViews, "whileCurrent">;
  now(): number;
};

export type NewsOut = ReturnType<typeof createNewsOut>;

export function createNewsOut(relay: RelayState, { views, now }: Deps) {
  const { bb, store } = relay;
  const news = createNews({ pluginId: bb.pluginId, store, now });

  /**
   * Sends the waiting news as the chat's turn closes, or the user's part of it as a card is left
   * holding it, above the card: each note a message of its own, in the order written. With a pointer to a cap question owed, the news waits for it to
   * be judged on the issues' views first, in the manager's serial path right after this step, which
   * can't await them: so the pointer, if it still waits, goes out with the rest (CN06 3). A judgment
   * that changes kept overtaking sends the news without it; the pointer follows from the next delivery.
   */
  function sendClosing(chat: Chat): void {
    if (!store.owedPointers(chat.coordinatorId).some(({ cap }) => cap !== null)) return void sendDue(chat, false, true);
    const sending = relay.inTurn(chat.coordinatorId, async () => {
      const caps = await capsJudged(chat);
      // why the turn read again: a message the user sent meanwhile holds the news for its own close.
      if (store.chat(chat.coordinatorId)?.threadId !== chat.threadId) return;
      sendDue(chat, relay.turnOf(chat) === "reading", caps);
    });
    relay.leftForTick(chat.threadId, sending);
  }

  /**
   * Whether a message of the user's is being answered now, and the owed cap pointers judged. why a
   * message on its way counts: the user just sent it, and the news goes after its answer, as its turn closes.
   */
  async function chatNow(chat: Chat): Promise<{ answering: Answering; caps: CapsJudged }> {
    const [arriving, caps] = await Promise.all([messageArriving(bb, chat.threadId), capsJudged(chat)]);
    return { answering: relay.turnOf(chat) === "reading" || (relay.turnOf(chat) === "none" && arriving), caps };
  }

  /**
   * Judges the questions at an issue's cap the chat owes a pointer to on the issues' views now: one
   * whose issue closed lapsed (rounds/cap.ts stillWaits), and its pointer is taken back. Whether it
   * judged them; false when changes kept overtaking the read, and they wait for the next delivery.
   */
  async function capsJudged(chat: Chat): Promise<CapsJudged> {
    const caps = store.owedPointers(chat.coordinatorId).filter(({ cap }) => cap !== null);
    if (caps.length === 0) return true;
    const lapsed = (current: readonly IssueView[]) => caps.filter((asked) => current.some(({ issue, status }) => issue.id === asked.issueId && !stillWaits(asked, isClosed(status))));
    const judged = await views.whileCurrent(chat.coordinatorId, (current) => store.dropPointers(chat.coordinatorId, lapsed(current).map(({ id }) => id)));
    return judged !== null;
  }

  /** Sends the chat's due news, each note a message: into the turn open in the chat (a card holds it), else each in a turn of its own; the notes sent. */
  const sendDue = (chat: Chat, answering: Answering, caps: CapsJudged): readonly News[] => news.send(chat, answering, caps, (note) => showNews(chat, note));

  /**
   * Shows a note of news as a message of its own: into the turn open in the chat, or in a turn of its
   * own, which bb shows unread and pushes. why keyed by its id: a retry after a crash between the
   * emit and the store's write names the same item.
   */
  function showNews(chat: Chat, note: News): void {
    const message = said({ providerItemId: `news-${note.id}` }, newsMarkdown(note));
    relay.emit(chat.deskId, chat.threadId, relay.isOpen(chat) ? message : [{ kind: "turn.open" }, ...message, { kind: "turn.boundary", status: "completed" }]);
  }

  /**
   * The Chat switch going off, in the manager's serial path: all of its chat's waiting news goes out
   * first, due or not, each note a message of its own, then `drop` closes the chat. why in
   * this path: a reply landing between the two would be kept for a chat that no longer takes it. A
   * send that fails closes nothing, and the news still waits for the next try.
   */
  const closeChat = (id: CoordinatorId, drop: () => void): Promise<void> =>
    relay.inTurn(id, async () => {
      const chat = store.chat(id);
      if (chat !== null) postWaiting(chat, await capsJudged(chat));
      drop();
    });

  /** Sends all of the chat's waiting news; refused, with bb's reason, when the chat can't take it. */
  function postWaiting(chat: Chat, caps: CapsJudged): void {
    try {
      news.flush(chat, caps, (note) => showNews(chat, note));
    } catch (error) {
      throw new Refusal({ code: "conflict", message: `The news waiting in its chat couldn't be posted there, so the chat stays on. Try again: ${messageOf(error)}` });
    }
  }

  /** Sends the manager's due news, in its serial path. */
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
