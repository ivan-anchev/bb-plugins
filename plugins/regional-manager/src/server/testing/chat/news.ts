// Tests only: a started manager with its chat on, driven through the fake bb as news tests drive it: a
// wake's turn writes crew_reply, and the chat's messages are read as bb shows them.
import { z } from "zod";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { memoryStorage } from "../memory-storage.ts";
import { coordinating } from "../flows.ts";
import { ISSUE, issueIn, settled, textOf } from "../helpers.ts";
import { asShown } from "../fake-bb/desk.ts";

export const MINUTE = 60_000;

/** How bb records a turn the desk completed. */
export const COMPLETED = "completed";

/** A started manager with its chat on. */
export async function chatting() {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  /** The chat's turns after its first, which only says it opened: each one's messages, and how it ended (null: still open). */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ messages, end }) => ({ messages: messages.map(({ text }) => asShown(text)), end: end?.status ?? null }));
  /** `minutes` pass, then a wake's turn writes `note` with crew_reply and ends; what crew_reply answered. */
  const wake = async (minutes: number, note: { summary: string; details?: string }) => {
    kit.clock.now += minutes * MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    const said = textOf(await kit.call("crew_reply", note, workThreadId));
    await kit.idle(workThreadId, null);
    await settled();
    return said;
  };
  /** What the directive draws for the chat's last message, read as the app reads it. */
  const opened = async () => (await kit.rpc.chatNotes({ ids: idsIn(turns().at(-1)?.messages.at(-1) ?? "") }))?.message;
  const waiting = () => kit.store.waitingNotes(coordinatorId).map(({ summary }) => summary);
  /** A note's id, by its summary as the store keeps it. */
  const idOf = (summary: string) => z.string().parse(storage.db.prepare("SELECT id FROM chat_notes WHERE summary = ?").pluck().get(summary));
  /** Files an issue on the manager's board; its id. */
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  return { kit, db: storage.db, coordinatorId, workThreadId, chatThreadId, turns, wake, opened, waiting, idOf, filed };
}

export const idsIn = (message: string): NoteId[] => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(message)?.[1]);

export const lead = (message: string | undefined): string | undefined => message?.split("\n\n")[0];

export const SENT = /^Sent to the user's chat as a new message\./;

export const KEPT = "Kept, not sent yet: a message of the user's waits on your answer, so this goes out after that answer, as a message of its own, once its turn closes. Nothing more is needed from you for it. Write nothing more here, and finish only your bookkeeping.";
