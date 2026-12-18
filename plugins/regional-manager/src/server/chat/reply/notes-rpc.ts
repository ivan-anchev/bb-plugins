// The notes' reads. chatNotes: what a manager's chat message names of its notes, read as the plugin's
// directive draws them: one note's Details row, a batch's rows, or an answer's Details row over the
// rows of the news it carries, one per subject, each update with where Show in work thread opens on
// it. workTurnOfMessage: where Show in work thread opens on a whole message, the turn that wrote its
// answer, or its first row. Answered only for a started manager's notes, and only with what the app reads.
import type { PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { ChatNotes, Coordinator, coordinatorContract } from "../../../contract.ts";
import { rows } from "../../../model/chat/news/batch.ts";
import { idsInMessage, type News, type Note, type NoteId } from "../../../model/chat/note.ts";
import type { Store } from "../../store/store.ts";
import { wordsOf, type WorkEventsBb } from "../work-events.ts";

/** The parts of bb the reads use: where a thread's storage is, and a chat's events, which hold its messages. */
type NotesBb = Pick<WorkEventsBb, "sdk"> & { sdk: { threads: { storageLocation(args: { threadId: string }): Promise<{ hostId: string; storageRootPath: string }> } } };

/** The notes one message names, as it reads: an answer carrying news, a row per subject; a batch of news when there are two or more; else one note. */
type Message = { kind: "note"; note: Note } | { kind: "batch"; rows: [Row, ...Row[]] } | { kind: "answer"; note: Note; rows: [Row, ...Row[]] };
type Row = ReturnType<typeof rows>[number];

export function notesHandlers(bb: NotesBb, store: Pick<Store, "notes" | "anchorsOf" | "coordinator" | "roleOfThread">): PluginRpcHandlers<Pick<typeof coordinatorContract, "chatNotes" | "workTurnOfMessage">> {
  return {
    chatNotes: async ({ ids }) => {
      const notes = store.notes(ids);
      const manager = notes[0] === undefined ? null : store.coordinator(notes[0].coordinatorId);
      const message = manager === null ? null : messageOf(notes, manager);
      if (manager === null || message === null) return null;
      const { hostId, storageRootPath } = await bb.sdk.threads.storageLocation({ threadId: manager.workThreadId });
      return { coordinatorId: manager.id, work: { threadId: manager.workThreadId, projectId: manager.projectId, hostId, storageRootPath }, message: shownOf(message, store.anchorsOf(ids)) };
    },

    workTurnOfMessage: async ({ threadId, messageSeq }) => {
      const role = store.roleOfThread(threadId);
      const manager = role?.kind === "chat" ? store.coordinator(role.coordinatorId) : null;
      if (manager?.threadId !== threadId) return null;
      const lead = leadOf(messageOf(store.notes(idsInMessage(await messageAt(bb, threadId, messageSeq))), manager));
      return { workThreadId: manager.workThreadId, messageSeq: lead === null ? null : (store.anchorsOf([lead.id]).get(lead.id) ?? null) };
    },
  };
}

// ------------------------------------------------------------------ layer 2

/** What the manager's notes among `notes` make; null: none of them is its. */
function messageOf(notes: readonly Note[], manager: Coordinator): Message | null {
  const mine = notes.filter(({ coordinatorId }) => coordinatorId === manager.id);
  // why found by urgency: an answer is kept after the news it carries, and the store reads back in the order kept.
  const answer = mine.find((note) => !isNews(note));
  const [first, ...more] = mine.filter(isNews);
  if (first === undefined) return answer === undefined ? null : { kind: "note", note: answer };
  if (answer !== undefined) return { kind: "answer", note: answer, rows: rows([first, ...more]) };
  return more.length === 0 ? { kind: "note", note: first } : { kind: "batch", rows: rows([first, ...more]) };
}

/** The note that leads a message, its answer or its first row, whose turn the message's Show in work thread opens; null: no message of notes. */
const leadOf = (message: Message | null): Note | null => (message === null ? null : message.kind === "batch" ? message.rows[0].latest : message.note);

/** The message as the directive draws it: each update of a batch with where its own Show in work thread opens, when it has an anchor. */
function shownOf(message: Message, anchors: ReadonlyMap<NoteId, number>): ChatNotes["message"] {
  if (message.kind === "note") return { kind: "note", note: shown(message.note), news: message.note.urgency === "answer" ? null : { at: message.note.at, about: message.note.about } };
  const update = (note: News) => {
    const at = anchors.get(note.id);
    return { ...shown(note), summary: note.summary, at: note.at, ...(at === undefined ? {} : { opensAt: at }) };
  };
  const [lead, ...after] = message.rows.map(({ latest, earlier }) => ({ about: latest.about, latest: update(latest), earlier: earlier.map(update) }));
  return message.kind === "batch" ? { kind: "batch", rows: [lead, ...after] } : { kind: "answer", note: shown(message.note), rows: [lead, ...after] };
}

/** The Markdown of the chat's message at `seq`, as bb recorded it; empty: no message of the desk's there. */
async function messageAt(bb: NotesBb, threadId: string, seq: number): Promise<string> {
  const [item] = await bb.sdk.threads.events.list({ threadId, types: ["item/completed"], afterSeq: String(seq - 1), order: "asc", limit: "1" });
  return item?.seq === seq ? (wordsOf(item.data) ?? "") : "";
}

const shown = ({ id, visual, details }: Note) => ({ id, visual, details });
const isNews = (note: Note): note is News => note.urgency !== "answer";
