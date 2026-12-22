import type { PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { ChatNotes, Coordinator, coordinatorContract } from "../../../contract.ts";
import { idsInMessage, type News, type Note, type NoteId } from "../../../model/chat/note.ts";
import type { Store } from "../../store/store.ts";
import { wordsOf, type WorkEventsBb } from "../work-events.ts";
import { historyRows, type HistoryRow } from "./history-rows.ts";

type NotesBb = Pick<WorkEventsBb, "sdk"> & { sdk: { threads: { storageLocation(args: { threadId: string }): Promise<{ hostId: string; storageRootPath: string }> } } };

type Message = { kind: "note"; note: Note } | { kind: "batch"; rows: [HistoryRow, ...HistoryRow[]] } | { kind: "answer"; note: Note; rows: [HistoryRow, ...HistoryRow[]] };

export function notesHandlers(bb: NotesBb, store: Pick<Store, "notes" | "anchorsOf" | "coordinator" | "roleOfThread">): PluginRpcHandlers<Pick<typeof coordinatorContract, "chatNotes" | "workTurnOfMessage">> {
  return {
    chatNotes: async ({ ids }) => {
      const notes = store.notes(ids);
      const manager = notes[0] === undefined ? null : store.coordinator(notes[0].coordinatorId);
      const message = manager === null ? null : messageOf(notes, manager);
      if (manager === null || message === null) return null;
      const { hostId, storageRootPath } = await bb.sdk.threads.storageLocation({ threadId: manager.workThreadId });
      return { coordinatorId: manager.id, work: { threadId: manager.workThreadId, projectId: manager.projectId, hostId, storageRootPath }, message: shownOf(message, store.anchorsOf(notes.map(({ id }) => id))) };
    },

    workTurnOfMessage: async ({ threadId, messageSeq }) => {
      const role = store.roleOfThread(threadId);
      const manager = role?.kind === "chat" ? store.coordinator(role.coordinatorId) : null;
      if (manager?.threadId !== threadId) return null;
      const lead = leadOf(idsInMessage(await messageAt(bb, threadId, messageSeq)), manager, store);
      return { workThreadId: manager.workThreadId, messageSeq: lead === null ? null : (store.anchorsOf([lead]).get(lead) ?? null) };
    },
  };
}

function messageOf(notes: readonly Note[], manager: Coordinator): Message | null {
  const mine = notes.filter(({ coordinatorId }) => coordinatorId === manager.id);
  const answer = mine.find((note) => !isNews(note));
  const [first, ...more] = mine.filter(isNews);
  if (first === undefined) return answer === undefined ? null : { kind: "note", note: answer };
  if (answer !== undefined) return { kind: "answer", note: answer, rows: historyRows([first, ...more]) };
  return more.length === 0 ? { kind: "note", note: first } : { kind: "batch", rows: historyRows([first, ...more]) };
}

function leadOf([first]: readonly NoteId[], manager: Coordinator, store: Pick<Store, "notes">): NoteId | null {
  const lead = first === undefined ? undefined : store.notes([first]).find(({ id }) => id === first);
  return lead?.coordinatorId === manager.id ? lead.id : null;
}

function shownOf(message: Message, anchors: ReadonlyMap<NoteId, number>): ChatNotes["message"] {
  if (message.kind === "note") return { kind: "note", note: shown(message.note), news: message.note.urgency === "answer" ? null : { at: message.note.at, about: message.note.about } };
  const update = (note: News) => {
    const at = anchors.get(note.id);
    return { ...shown(note), summary: note.summary, at: note.at, ...(at === undefined ? {} : { opensAt: at }) };
  };
  const [lead, ...after] = message.rows.map(({ latest, earlier }) => ({ about: latest.about, latest: update(latest), earlier: earlier.map(update) }));
  return message.kind === "batch" ? { kind: "batch", rows: [lead, ...after] } : { kind: "answer", note: shown(message.note), rows: [lead, ...after] };
}

async function messageAt(bb: NotesBb, threadId: string, seq: number): Promise<string> {
  const [item] = await bb.sdk.threads.events.list({ threadId, types: ["item/completed"], afterSeq: String(seq - 1), order: "asc", limit: "1" });
  return item?.seq === seq ? (wordsOf(item.data) ?? "") : "";
}

const shown = ({ id, visual, details }: Note) => ({ id, visual, details });
const isNews = (note: Note): note is News => note.urgency !== "answer";
