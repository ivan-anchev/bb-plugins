import { randomUUID } from "node:crypto";
import type { experimental_PluginServerBridgeHost as Host } from "@get-bb/plugin-sdk";
import type { Close } from "../../../model/chat/chat-turn.ts";
import { messageMarkdown, newNoteId, type Note, type Written } from "../../../model/chat/note.ts";
import type { Chat } from "../../store/chat/chat-store.ts";

export type Delta = Parameters<Host["emit"]>[1][number];

export const newKey = () => ({ providerItemId: `note-${randomUUID()}` });

export const said = (key: { providerItemId: string }, text: string): Delta[] => [
  { kind: "item.open", key, item: { type: "agentMessage", text: "" } },
  { kind: "item.close", key, status: "completed", item: { type: "agentMessage", text } },
];

export const saidNote = (note: Note): Delta[] => said({ providerItemId: note.id }, messageMarkdown(note.id, note));

export const boundary = (close: Close): Delta =>
  close.kind === "failed" ? { kind: "turn.boundary", status: "failed", error: { message: close.message } } : { kind: "turn.boundary", status: close.kind };

export const noteOf = (chat: Chat, written: Written): Note => ({ id: newNoteId(), coordinatorId: chat.coordinatorId, ...written, urgency: "answer" });
