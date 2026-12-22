import { coordinating } from "../flows.ts";
import { settled, textOf } from "../helpers.ts";
import { asShown, type ShownTurn } from "../fake-bb/desk.ts";

export const OPENED = "I'll talk with you here from now on. My history, and what I do between your messages, stay in my work thread: open it with Work thread, above the composer.";

export async function chatting() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  const turns = (): ShownTurn[] => kit.desks.turns(chatThreadId).slice(1);
  const send = async (text: string, ...attached: { type: "localImage" | "localFile"; path: string }[]) => {
    await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }, ...attached]);
    await settled();
  };
  const reply = async (text: string) => textOf(await kit.call("crew_reply", { summary: text }, workThreadId));
  const workEnds = async (lastWords: string | null) => {
    await kit.idle(workThreadId, lastWords);
    await settled();
  };
  const wake = async () => {
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    await settled();
  };
  return { kit, coordinatorId, workThreadId, chatThreadId, turns, send, reply, workEnds, wake };
}

export const answered = (user: string, messages: string[], end: ShownTurn["end"] = { status: "completed", error: null }) => ({ by: "user", user: [user], messages, end });

export const textsOf = (turns: ShownTurn[]) => turns.map(({ by, user, messages, end }) => ({ by, user, messages: messages.map(({ text }) => asShown(text)), end }));

export const leadsOf = (turns: ShownTurn[]) => textsOf(turns).map((turn) => ({ ...turn, messages: turn.messages.map((text) => text.split("\n\n")[0]) }));

export const newsTurn = (...summaries: string[]) => ({ by: "desk", user: [], messages: summaries, end: { status: "completed", error: null } });

export type Chatting = Awaited<ReturnType<typeof chatting>>;

export function stalePosts({ kit, chatThreadId, workThreadId }: Chatting): string[] {
  const opened = kit.thread(chatThreadId).turns;
  const work = kit.thread(workThreadId);
  const endOf = (seq: number): number => work.ends.find((end) => end > seq) ?? Infinity;
  return kit.desks.turns(chatThreadId).flatMap(({ messages }, turn) => {
    const stale = new Set(work.messages.filter(({ seq }) => endOf(seq) < (opened[turn] ?? 0)).map(({ text }) => asShown(text)));
    return messages.flatMap(({ text }) => (stale.has(text) ? [text] : []));
  });
}
