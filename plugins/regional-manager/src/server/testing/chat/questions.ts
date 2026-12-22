// Tests only: a started manager with its chat on, asking questions on no issue there as the card tests
// drive it, and how they read the chat's cards and messages.
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { decisionIdSchema } from "../../../model/decision.ts";
import { coordinating } from "../flows.ts";
import { settled } from "../helpers.ts";
import { asShown, type ShownTurn } from "../fake-bb/desk.ts";

export const QUESTION = "Digest at 09:00 or 17:00?";

export const CONTEXT = "You asked for a daily digest of the crew's work.";

export const d1 = decisionIdSchema.parse("d1");

/** A started manager with its chat on, idle, and what a test drives and reads of it. */
export async function chatting() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  /** crew_ask_user from the work thread, its card shown as far as the plugin goes on its own. */
  const ask = async (args: Record<string, unknown>) => {
    const result = await kit.call("crew_ask_user", { question: QUESTION, ...args }, workThreadId);
    await settled();
    return result;
  };
  /** The chat's turns after its first, which only says it opened: who opened each, its messages' text, and its end. */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ by, user, messages, end }: ShownTurn) => ({ by, user, messages: messages.map(({ text }) => asShown(text)), end }));
  /** The chat's cards as bb keeps them: each one's status, question and options. */
  const cards = () =>
    kit.thread(chatThreadId).asks.map(({ status, payload }) => ({ status, ...(payload.kind === "user_question" ? { question: payload.questions[0]?.prompt, options: payload.questions[0]?.options?.map(({ label, description }) => [label, description ?? null]) } : {}) }));
  const outcome = (id = d1) => kit.store.decision(id)?.outcome ?? null;
  /** What the chat's last message's Details row opens to. */
  const opened = async () => {
    const read = await kit.rpc.chatNotes({ ids: await idsShown(turns) });
    return read?.message.kind === "note" ? [read.message.note] : read?.message.rows.map(({ latest }) => latest);
  };
  return { kit, coordinatorId, workThreadId, chatThreadId, ask, turns, cards, outcome, opened };
}

/** The note ids the chat's last message names in its Details row. */
export const idsShown = async (turns: () => { messages: string[] }[]): Promise<NoteId[]> => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(turns().at(-1)?.messages.at(-1) ?? "")?.[1]);

export const open = (messages: string[]) => ({ by: "desk", user: [], messages, end: null });

/** The turns, each message by its first paragraph: a note's summary, without the directive line news always carries. */
export const leads = (turns: { messages: string[] }[]) => turns.map((turn) => ({ ...turn, messages: turn.messages.map((text) => text.split("\n\n")[0]) }));

export const ended = (messages: string[], status: "completed" | "interrupted" = "completed") => ({ by: "desk", user: [], messages, end: { status, error: null } });
