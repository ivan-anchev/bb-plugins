import { z } from "zod";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { memoryStorage } from "../memory-storage.ts";
import { coordinating } from "../flows.ts";
import { ISSUE, issueIn, settled, textOf } from "../helpers.ts";
import { asShown } from "../fake-bb/desk.ts";

export const MINUTE = 60_000;

export const COMPLETED = "completed";

export async function chatting() {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ messages, end }) => ({ messages: messages.map(({ text }) => asShown(text)), end: end?.status ?? null }));
  const wake = async (minutes: number, note: { summary: string; details?: string }) => {
    kit.clock.now += minutes * MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    const said = textOf(await kit.call("crew_reply", note, workThreadId));
    await kit.idle(workThreadId, null);
    await settled();
    return said;
  };
  const opened = async () => (await kit.rpc.chatNotes({ ids: idsIn(turns().at(-1)?.messages.at(-1) ?? "") }))?.message;
  const waiting = () => kit.store.waitingNotes(coordinatorId).map(({ summary }) => summary);
  const idOf = (summary: string) => z.string().parse(storage.db.prepare("SELECT id FROM chat_notes WHERE summary = ?").pluck().get(summary));
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  return { kit, db: storage.db, coordinatorId, workThreadId, chatThreadId, turns, wake, opened, waiting, idOf, filed };
}

export const idsIn = (message: string): NoteId[] => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(message)?.[1]);

export const lead = (message: string | undefined): string | undefined => message?.split("\n\n")[0];

export const SENT = /^Sent to the user's chat as a new message\./;

export const KEPT = "Kept, not sent yet: a message of the user's waits on your answer, so this goes out after that answer, as a message of its own, once its turn closes. Nothing more is needed from you for it. Write nothing more here, and finish only your bookkeeping.";
