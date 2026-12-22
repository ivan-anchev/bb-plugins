import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { decisionIdSchema } from "../../../model/decision.ts";
import { coordinating } from "../flows.ts";
import { settled } from "../helpers.ts";
import { asShown, type ShownTurn } from "../fake-bb/desk.ts";

export const QUESTION = "Digest at 09:00 or 17:00?";

export const CONTEXT = "You asked for a daily digest of the crew's work.";

export const d1 = decisionIdSchema.parse("d1");

export async function chatting() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  const ask = async (args: Record<string, unknown>) => {
    const result = await kit.call("crew_ask_user", { question: QUESTION, ...args }, workThreadId);
    await settled();
    return result;
  };
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ by, user, messages, end }: ShownTurn) => ({ by, user, messages: messages.map(({ text }) => asShown(text)), end }));
  const cards = () =>
    kit.thread(chatThreadId).asks.map(({ status, payload }) => ({ status, ...(payload.kind === "user_question" ? { question: payload.questions[0]?.prompt, options: payload.questions[0]?.options?.map(({ label, description }) => [label, description ?? null]) } : {}) }));
  const outcome = (id = d1) => kit.store.decision(id)?.outcome ?? null;
  const opened = async () => {
    const read = await kit.rpc.chatNotes({ ids: await idsShown(turns) });
    return read?.message.kind === "note" ? [read.message.note] : read?.message.rows.map(({ latest }) => latest);
  };
  return { kit, coordinatorId, workThreadId, chatThreadId, ask, turns, cards, outcome, opened };
}

export const idsShown = async (turns: () => { messages: string[] }[]): Promise<NoteId[]> => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(turns().at(-1)?.messages.at(-1) ?? "")?.[1]);

export const open = (messages: string[]) => ({ by: "desk", user: [], messages, end: null });

export const leads = (turns: { messages: string[] }[]) => turns.map((turn) => ({ ...turn, messages: turn.messages.map((text) => text.split("\n\n")[0]) }));

export const ended = (messages: string[], status: "completed" | "interrupted" = "completed") => ({ by: "desk", user: [], messages, end: { status, error: null } });
