import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { attachmentIdSchema, attachmentUrl } from "../../../model/attachment.ts";
import { noteIdSchema, type News, type Note } from "../../../model/chat/note.ts";
import type { Subject } from "../../../model/chat/news/subject.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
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
  urgency: "answer",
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
  assert.deepEqual(store.notes([second.id, first.id]), [first, second], "in the order they were kept, whatever the order asked");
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

// News waits unposted until it is due; posting it shows its message and stamps it in one
// transaction, and turning the chat off drops what still waits with the switch.

/** Odd notes are about an issue, even ones about a release in the manager's words, with its line. */
const newsOf = (n: number, urgency: "news" | "now", at: number): News => ({ ...noteOf(n, null), urgency, at, unreadSummary: n % 2 === 0 ? `Line over ${n}.` : null, about: n % 2 === 0 ? RELEASE : ISSUE });
const ISSUE: Subject = { kind: "issue", issueId: issueIdSchema.parse("BBP-12") };
const RELEASE: Subject = { kind: "words", words: "The 0.57 release" };

test("news is kept waiting, oldest first; once posted it is news sent since any earlier read, and waits no more", () => {
  const { store } = freshStore();
  const [first, second, answer] = [newsOf(1, "news", 3_000), newsOf(2, "now", 2_500), noteOf(3, null)];
  store.recordNote({ ...posted(first, 10), files: [] });
  store.recordNote({ ...posted(second, 12), files: [] });
  store.recordNote({ ...posted(answer, 14), files: [] });

  assert.deepEqual(store.waitingNotes(MANAGER), [second, first]);
  assert.deepEqual(store.managersWithNewsWaiting(), [MANAGER]);
  assert.deepEqual(store.newsSentSince(MANAGER, 0), []);

  const shown: string[] = [];
  store.markPosted([second.id, first.id], 4_000, () => shown.push("batch"));

  assert.deepEqual(shown, ["batch"]);
  assert.deepEqual(store.waitingNotes(MANAGER), []);
  assert.deepEqual(store.managersWithNewsWaiting(), []);
  assert.deepEqual(store.newsSentSince(MANAGER, 3_999), [second, first]);
  assert.deepEqual(store.newsSentSince(MANAGER, 4_000), [], "read at the moment it was posted");
});

test("a post whose show throws, or whose stamp fails after it, leaves its news waiting; the retry posts it", () => {
  const { db, store } = freshStore();
  const [first, second] = [newsOf(1, "news", 3_000), newsOf(2, "news", 3_100)];
  store.recordNote({ ...posted(first, 10), files: [] });
  store.recordNote({ ...posted(second, 12), files: [] });

  assert.throws(() => store.markPosted([first.id, second.id], 4_000, () => assert.fail("bb is gone")), /bb is gone/);
  assert.deepEqual(store.waitingNotes(MANAGER), [first, second]);

  const allow = failWrites(db, "UPDATE", "chat_notes", `NEW.id = '${second.id}'`);
  assert.throws(() => store.markPosted([first.id, second.id], 4_000, () => {}), /forced failure/);
  assert.deepEqual(store.waitingNotes(MANAGER), [first, second], "the first stamp was undone with the second");

  allow();
  store.markPosted([first.id, second.id], 4_000, () => {});
  assert.deepEqual(store.waitingNotes(MANAGER), []);
});

test("turning the chat off keeps every note: its news was posted just before; a failed close keeps the chat and writes no update, and the retry closes it", () => {
  const { db, store } = freshStore();
  store.bindTicket(store.ensureChatTicket(MANAGER, { deskId: "rm-chat-codex", from: "switch" }, 2_000).ticket, "thr_chat", 2_100);
  const chat = store.chat(MANAGER) ?? assert.fail("no chat");
  const sent = newsOf(1, "news", 3_000);
  store.recordNote({ ...posted(sent, 10), chat, files: [] });
  store.markPosted([sent.id], 3_050, () => {});
  const updates = (): number => z.number().parse(db.prepare("SELECT COUNT(*) FROM events WHERE event LIKE '%chat-switched%'").pluck().get());
  const before = updates();

  const allow = failWrites(db, "INSERT", "events");
  assert.throws(() => store.dropChat(MANAGER, 4_000), /forced failure/);
  assert.equal(store.coordinator(MANAGER)?.threadId, "thr_chat", "the chat stays on");
  assert.equal(updates(), before);

  allow();
  store.dropChat(MANAGER, 4_000);
  assert.equal(store.chat(MANAGER), null);
  assert.equal(updates(), before + 1, "the manager is told once");
  assert.deepEqual(store.notes([sent.id]), [sent], "what was posted stays readable");
});

test("a chat ticket no thread bound is taken back with its role; a failed delete keeps both, and the retry takes them; a bound one stays", () => {
  const { db, store } = freshStore();
  store.ensureChatTicket(MANAGER, { deskId: "rm-chat-codex", from: "switch" }, 2_000);

  const allow = failWrites(db, "DELETE", "roles");
  assert.throws(() => store.discardUnboundChat(MANAGER), /forced failure/);
  assert.notEqual(store.chatOf(MANAGER), null, "the ticket stays with its role");

  allow();
  store.discardUnboundChat(MANAGER);
  assert.equal(store.chatOf(MANAGER), null);
  assert.equal(z.number().parse(db.prepare("SELECT COUNT(*) FROM roles WHERE json_extract(role, '$.kind') = 'chat'").pluck().get()), 0);

  store.bindTicket(store.ensureChatTicket(MANAGER, { deskId: "rm-chat-codex", from: "switch" }, 3_000).ticket, "thr_chat", 3_100);
  store.discardUnboundChat(MANAGER);
  assert.equal(store.chat(MANAGER)?.threadId, "thr_chat");
});

test("news kept before subjects reads back about none; a note that is half answer, half news can't be kept", () => {
  const { db, storage } = memoryStorage();
  const before = MIGRATIONS.findIndex((statement) => statement.includes("CREATE TABLE chat_notes_sum"));
  storage.migrate(db, MIGRATIONS.slice(0, before));
  const kept: News = { ...newsOf(1, "news", 3_000), about: null };
  // why off for these rows alone: they stand for a manager's whole history, of which the test needs its note.
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, name, avatar, created_at) VALUES (?, ?, '', ?, ?, ?)").run(MANAGER, "manager-1", "Manager 1", "{}", 1_000);
  db.prepare("INSERT INTO chat_notes (id, coordinator_id, summary, urgency, at) VALUES (?, ?, ?, 'news', ?)").run(kept.id, MANAGER, kept.summary, 3_000);
  db.pragma("foreign_keys = ON");

  const store = openStore(storage);

  assert.deepEqual(store.waitingNotes(MANAGER), [kept]);
  const insert = db.prepare("INSERT INTO chat_notes (id, coordinator_id, summary, urgency, at, posted_at, unread_summary, about) VALUES (?, ?, 'x', ?, ?, ?, ?, ?)");
  assert.throws(() => insert.run("a", MANAGER, "answer", null, null, null, "BBP-12"), /CHECK/, "an answer is about nothing");
  assert.throws(() => insert.run("b", MANAGER, "answer", null, 4_000, null, null), /CHECK/, "an answer is never waiting news");
  assert.throws(() => insert.run("c", MANAGER, "news", null, null, null, null), /CHECK/, "news has its time");
  assert.throws(() => insert.run("d", MANAGER, "later", 3_000, null, null, null), /CHECK/);
});
