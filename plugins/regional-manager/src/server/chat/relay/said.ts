// What the relay says in a manager's chat, as the deltas bb's desk host draws: a message, a note of
// what the manager wrote, a turn's close.
import { randomUUID } from "node:crypto";
import type { experimental_PluginServerBridgeHost as Host } from "@get-bb/plugin-sdk";
import type { Close } from "../../../model/chat/chat-turn.ts";
import { messageMarkdown, newNoteId, type Note, type Written } from "../../../model/chat/note.ts";
import type { Chat } from "../../store/chat/chat-store.ts";

export type Delta = Parameters<Host["emit"]>[1][number];

export const newKey = () => ({ providerItemId: `note-${randomUUID()}` });

/** A whole message, as one item opened and closed. */
export const said = (key: { providerItemId: string }, text: string): Delta[] => [
  { kind: "item.open", key, item: { type: "agentMessage", text: "" } },
  { kind: "item.close", key, status: "completed", item: { type: "agentMessage", text } },
];

/** A note as one chat message, keyed by its id: its summary, and the Details row's directive when it has more (note.ts messageMarkdown). */
export const saidNote = (note: Note): Delta[] => said({ providerItemId: note.id }, messageMarkdown(note.id, note));

export const boundary = (close: Close): Delta =>
  close.kind === "failed" ? { kind: "turn.boundary", status: "failed", error: { message: close.message } } : { kind: "turn.boundary", status: close.kind };

/** An answer of what the manager wrote, under an id the plugin mints: bb gives a tool call none of its own. */
export const noteOf = (chat: Chat, written: Written): Note => ({ id: newNoteId(), coordinatorId: chat.coordinatorId, ...written, urgency: "answer" });
