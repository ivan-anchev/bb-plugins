import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentIdSchema, attachmentUrl } from "../../../model/attachment.ts";
import { noteIdSchema, type Note } from "../../../model/chat/note.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { MIGRATIONS } from "../migrations.ts";
import { openStore } from "../store.ts";
import { failWrites, freshStore, MANAGER, OTHER_MANAGER } from "../test-store.ts";
import type { Chat } from "./chat-store.ts";

// A note is its work turn's one reply: what it says and the images it shows are kept with that reply
// in one transaction, so a failed write keeps none of them, and the same note can then be kept.

const CHAT: Chat = { coordinatorId: MANAGER, threadId: "thr_chat", workThreadId: "thr_manager_1", deskId: "rm-chat-claude-code" };
const IMAGE = attachmentIdSchema.parse("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed");
const noteOf = (n: number, details: string | null): Note => ({
  id: noteIdSchema.parse(`reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b1${n}`),
  coordinatorId: MANAGER,
  summary: `Summary ${n}.`,
  visual: null,
  details,
});
const posted = (note: Note, workTurnSeq: number) => ({ note, chat: CHAT, workTurnSeq, anchorSeq: null, at: 2_000, files: [{ id: IMAGE, name: "board.png", type: "image/png" as const, bytes: new Uint8Array([1, 2, 3]) }] });

test("a note is kept with its images, and read back by its id", () => {
  const { store } = freshStore();
  const note = noteOf(1, `The board: ![board](${attachmentUrl(MANAGER, IMAGE)})`);

  assert.equal(store.recordNote(posted(note, 10)), true);

  assert.deepEqual(store.notes([note.id]), [note]);
  assert.deepEqual(store.attachmentFile(MANAGER, IMAGE), { name: "board.png", type: "image/png", bytes: Buffer.from([1, 2, 3]) });
});

test("a note whose image write fails keeps nothing: no note, no reply for its work turn, no image; the same note then keeps", () => {
  const { db, store } = freshStore();
  const note = noteOf(1, "Details.");
  const allow = failWrites(db, "INSERT", "attachment_files");

  assert.throws(() => store.recordNote(posted(note, 10)), /forced failure/);
  assert.deepEqual(store.notes([note.id]), []);
  assert.equal(store.attachmentFile(MANAGER, IMAGE), null);
  assert.deepEqual(store.unanchoredReplies(CHAT.workThreadId), [], "no reply was recorded for the turn");

  allow();
  assert.equal(store.recordNote(posted(note, 10)), true, "the retry keeps it, its turn still unreplied");
  assert.deepEqual(store.notes([note.id]), [note]);
  assert.notEqual(store.attachmentFile(MANAGER, IMAGE), null);
});

test("a second note in the same work turn keeps nothing; the next turn's keeps", () => {
  const { store } = freshStore();
  const [first, second] = [noteOf(1, null), noteOf(2, "More.")];
  store.recordNote({ ...posted(first, 10), files: [] });

  assert.equal(store.recordNote(posted(second, 10)), false);
  assert.deepEqual(store.notes([second.id]), []);
  assert.equal(store.attachmentFile(MANAGER, IMAGE), null);

  assert.equal(store.recordNote(posted(second, 12)), true);
  assert.deepEqual(store.notes([first.id, second.id]), [first, second]);
});

test("removing a manager removes its notes, and leaves another's", () => {
  const { store } = freshStore();
  const mine = noteOf(1, null);
  const theirs = { ...noteOf(2, null), coordinatorId: OTHER_MANAGER };
  store.recordNote({ ...posted(mine, 10), files: [] });
  store.recordNote({ ...posted(theirs, 10), chat: { ...CHAT, coordinatorId: OTHER_MANAGER, workThreadId: "thr_manager_2" }, files: [] });

  store.removeCoordinator(MANAGER);

  assert.deepEqual(store.notes([mine.id, theirs.id]), [theirs]);
});

// A note no reply row stands for, a turn's fallback or a question's context, is kept on its own,
// all of one settle's notes in one transaction.

test("notes no reply stands for are kept and read back; a failed write of one keeps none of them, and the retry keeps both", () => {
  const { db, store } = freshStore();
  const [fallback, context] = [noteOf(1, "All 900 characters."), noteOf(2, null)];
  const allow = failWrites(db, "INSERT", "chat_notes", `NEW.id = '${context.id}'`);

  assert.throws(() => store.insertNotes([fallback, context]), /forced failure/);
  assert.deepEqual(store.notes([fallback.id, context.id]), [], "the first write was undone with the second");

  allow();
  store.insertNotes([fallback, context]);
  assert.deepEqual(store.notes([fallback.id, context.id]), [fallback, context]);
  assert.deepEqual(store.unanchoredReplies(CHAT.workThreadId), [], "no reply was recorded for them");
});

test("a reply's note kept before the upgrade reads back after it, and a note with no reply can then be kept", () => {
  const { db, storage } = memoryStorage();
  const before = MIGRATIONS.findIndex((statement) => statement.includes("CREATE TABLE chat_notes_unbound"));
  storage.migrate(db, MIGRATIONS.slice(0, before));
  const reply = noteOf(1, "Kept before.");
  // why off for these rows alone: they stand for a manager's whole history, of which the test needs its reply.
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, name, avatar, created_at) VALUES (?, ?, '', ?, ?, ?)").run(MANAGER, "manager-1", "Manager 1", "{}", 1_000);
  db.prepare("INSERT INTO chat_replies (coordinator_id, id, chat_thread_id, work_thread_id, work_turn_seq, at) VALUES (?, ?, ?, ?, ?, ?)").run(MANAGER, reply.id, CHAT.threadId, CHAT.workThreadId, 10, 2_000);
  db.prepare("INSERT INTO chat_notes (id, coordinator_id, summary, details) VALUES (?, ?, ?, ?)").run(reply.id, MANAGER, reply.summary, reply.details);
  db.pragma("foreign_keys = ON");

  const store = openStore(storage);
  const fallback = noteOf(2, "No reply stands for this one.");
  store.insertNotes([fallback]);

  assert.deepEqual(store.notes([reply.id, fallback.id]), [reply, fallback]);
});
