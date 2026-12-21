import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { attachmentIdSchema, attachmentUrl } from "../../../model/attachment.ts";
import { noteIdSchema, type News, type Note } from "../../../model/chat/note.ts";
import { pointerOf } from "../../../model/chat/news/pointer.ts";
import type { Subject } from "../../../model/chat/news/subject.ts";
import { issueIdSchema, type IssueId } from "../../../model/issue/issue.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { MIGRATIONS } from "../migrations.ts";
import { openStore } from "../store.ts";
import { failWrites, filedIssue, freshStore, MANAGER, newIssue, OTHER_MANAGER } from "../test-store.ts";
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

test("notes no reply stands for are kept and read back, each opening the work thread where it was kept to; a failed write of one keeps none of them, and the retry keeps both", () => {
  const { db, store } = freshStore();
  const [fallback, context] = [noteOf(1, "All 900 characters."), noteOf(2, null)];
  const kept = [{ note: fallback, anchorSeq: 41 }, { note: context, anchorSeq: null }];
  const allow = failWrites(db, "INSERT", "chat_notes", `NEW.id = '${context.id}'`);

  assert.throws(() => store.insertNotes(kept), /forced failure/);
  assert.deepEqual(store.notes([fallback.id, context.id]), [], "the first write was undone with the second");

  allow();
  store.insertNotes(kept);
  assert.deepEqual(store.notes([fallback.id, context.id]), [fallback, context]);
  assert.deepEqual([...store.anchorsOf([fallback.id, context.id])], [[fallback.id, 41]], "the fallback opens at its words; the context nowhere");
  assert.deepEqual(store.unanchoredReplies(CHAT.workThreadId), [], "no reply was recorded for them");
});

test("a reply kept unanchored is anchored once its turn ends; a failed write of either the anchor or the search leaves it to search for, and the retry anchors it", () => {
  const { db, store } = freshStore();
  const [answer, wake] = [noteOf(1, null), noteOf(2, null)];
  store.recordNote({ ...posted(answer, 10), anchorSeq: 9, files: [] });
  store.recordNote({ ...posted(wake, 20), files: [] });
  assert.deepEqual([...store.anchorsOf([answer.id, wake.id])], [[answer.id, 9]], "an answer opens at the user's message as it is kept");
  assert.deepEqual(store.unanchoredReplies(CHAT.workThreadId), [{ id: wake.id, workTurnSeq: 20 }]);

  for (const table of ["chat_notes", "chat_replies"]) {
    const allow = failWrites(db, "UPDATE", table);
    assert.throws(() => store.anchorReply(wake.id, 25), /forced failure/, table);
    assert.deepEqual([...store.anchorsOf([wake.id])], [], `no anchor once ${table}'s write failed`);
    assert.deepEqual(store.unanchoredReplies(CHAT.workThreadId), [{ id: wake.id, workTurnSeq: 20 }], `still to search for once ${table}'s write failed`);
    allow();
  }

  store.anchorReply(wake.id, 25);
  assert.deepEqual([...store.anchorsOf([answer.id, wake.id])], [[answer.id, 9], [wake.id, 25]]);
  assert.deepEqual(store.unanchoredReplies(CHAT.workThreadId), []);
});

test("a reply's anchor kept on its reply before the upgrade is its note's after it", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((statement) => statement.includes("ADD COLUMN anchor_seq"))));
  const [anchored, searching] = [noteOf(1, null), noteOf(2, null)];
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, name, avatar, created_at) VALUES (?, ?, '', ?, ?, ?)").run(MANAGER, "manager-1", "Manager 1", "{}", 1_000);
  for (const [note, turn, anchor] of [[anchored, 10, 9], [searching, 20, null]] as const) {
    db.prepare("INSERT INTO chat_replies (coordinator_id, id, chat_thread_id, work_thread_id, work_turn_seq, anchor_seq, anchor_searched, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(MANAGER, note.id, CHAT.threadId, CHAT.workThreadId, turn, anchor, anchor === null ? 0 : 1, 2_000);
    db.prepare("INSERT INTO chat_notes (id, coordinator_id, summary, urgency) VALUES (?, ?, ?, 'answer')").run(note.id, MANAGER, note.summary);
  }
  db.pragma("foreign_keys = ON");

  const store = openStore(storage);

  assert.deepEqual([...store.anchorsOf([anchored.id, searching.id])], [[anchored.id, 9]]);
  assert.deepEqual(store.unanchoredReplies(CHAT.workThreadId), [{ id: searching.id, workTurnSeq: 20 }]);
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
  store.insertNotes([{ note: fallback, anchorSeq: null }]);

  assert.deepEqual(store.notes([reply.id, fallback.id]), [reply, fallback]);
});

// News waits unposted until it is due; posting it shows its message and stamps it in one
// transaction, and turning the chat off drops what still waits with the switch.

/** Odd notes are about an issue, even ones about a release in the manager's words. */
const newsOf = (n: number, urgency: "news" | "now", at: number): Extract<News, { asks: null }> => {
  const { id, coordinatorId, summary, visual, details } = noteOf(n, null);
  return { id, coordinatorId, summary, visual, details, urgency, at, about: n % 2 === 0 ? RELEASE : ISSUE, asks: null };
};
const ISSUE: Subject = { kind: "issue", issueId: issueIdSchema.parse("BBP-12") };
const RELEASE: Subject = { kind: "words", words: "The 0.57 release" };

test("news is kept waiting, oldest first; each note posted is a message of its own, and waits no more", () => {
  const { store } = freshStore();
  const [first, second, answer] = [newsOf(1, "news", 3_000), newsOf(2, "now", 2_500), noteOf(3, null)];
  store.recordNote({ ...posted(first, 10), files: [] });
  store.recordNote({ ...posted(second, 12), files: [] });
  store.recordNote({ ...posted(answer, 14), files: [] });

  assert.deepEqual(store.waitingNotes(MANAGER), [second, first]);
  assert.deepEqual(store.managersWithNewsWaiting(), [MANAGER]);

  const shown: string[] = [];
  store.markPosted(second, 4_000, () => shown.push(second.id));
  assert.deepEqual([shown, store.waitingNotes(MANAGER)], [[second.id], [first]]);
  store.markPosted(first, 4_000, () => shown.push(first.id));

  assert.deepEqual(shown, [second.id, first.id]);
  assert.deepEqual(store.waitingNotes(MANAGER), []);
  assert.deepEqual(store.managersWithNewsWaiting(), []);
  assert.deepEqual([store.messageOf(first.id), store.notes([first.id])], [first.id, [first]], "a message of its own, which reads back alone");
});

test("a post whose show throws, or whose stamp fails, leaves its note waiting and shows nothing; the retry posts it", () => {
  const { db, store } = freshStore();
  const note = newsOf(1, "news", 3_000);
  store.recordNote({ ...posted(note, 10), files: [] });
  const shown: string[] = [];

  assert.throws(() => store.markPosted(note, 4_000, () => assert.fail("bb is gone")), /bb is gone/);
  assert.deepEqual(store.waitingNotes(MANAGER), [note]);

  const allow = failWrites(db, "UPDATE", "chat_notes", `NEW.id = '${note.id}'`);
  assert.throws(() => store.markPosted(note, 4_000, () => shown.push("shown")), /forced failure/);
  assert.deepEqual([shown, store.waitingNotes(MANAGER)], [[], [note]], "a failed stamp shows nothing");

  allow();
  store.markPosted(note, 4_000, () => shown.push("shown"));
  assert.deepEqual([shown, store.waitingNotes(MANAGER)], [["shown"], []]);
});

test("an answer records its reply and shows it at once, leaving waiting news to wait; a failed write or a show that throws leaves the reply unrecorded, and the retry posts it", () => {
  const { db, store } = freshStore();
  const [waiting, answer] = [newsOf(1, "news", 3_000), noteOf(3, null)];
  store.recordNote({ ...posted(waiting, 10), files: [] });
  const shown: string[] = [];

  const allow = failWrites(db, "INSERT", "chat_notes", `NEW.id = '${answer.id}'`);
  assert.throws(() => store.recordAnswer({ ...posted(answer, 14), at: 4_000 }, () => shown.push("answer")), /forced failure/);
  allow();
  assert.throws(() => store.recordAnswer({ ...posted(answer, 14), at: 4_000 }, () => assert.fail("bb is gone")), /bb is gone/);
  assert.deepEqual([shown, store.notes([answer.id])], [[], []], "nothing kept, nothing shown");

  assert.equal(store.recordAnswer({ ...posted(answer, 14), at: 4_000 }, () => shown.push("answer")), true);
  assert.deepEqual([shown, store.notes([answer.id]), store.waitingNotes(MANAGER)], [["answer"], [answer], [waiting]], "the news still waits, for the turn's close");
  assert.equal(store.recordAnswer({ ...posted(noteOf(4, null), 14), at: 4_100 }, () => shown.push("again")), false, "the turn has its reply");
  assert.deepEqual(shown, ["answer"]);
});

test("a message 0.65 posted with rows reads back whole: the notes its directive names and the news that joined it later, in the order kept", () => {
  const { db, store } = freshStore();
  const [first, second, joined, later] = [newsOf(1, "news", 3_000), newsOf(2, "news", 3_100), newsOf(3, "news", 5_000), newsOf(4, "news", 6_000)];
  for (const [note, seq] of [[first, 10], [second, 12], [joined, 14], [later, 16]] as const) store.recordNote({ ...posted(note, seq), files: [] });
  // As 0.65 stamped a batch and a row that joined it later: every note under the message's first.
  const stamp = db.prepare("UPDATE chat_notes SET posted_at = ?, message_id = ? WHERE id = ?");
  for (const [note, at] of [[first, 4_000], [second, 4_000], [joined, 5_100]] as const) stamp.run(at, first.id, note.id);

  assert.deepEqual(store.notes([first.id, second.id]), [first, second, joined], "the joined note reads with the message");
  assert.deepEqual(store.notes([later.id]), [later], "another note reads alone");
  assert.equal(store.messageOf(joined.id), first.id);
});

test("turning the chat off keeps every note: its news was posted just before; a failed close keeps the chat and writes no update, and the retry closes it", () => {
  const { db, store } = freshStore();
  store.bindTicket(store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000).ticket, "thr_chat", 2_100);
  const chat = store.chat(MANAGER) ?? assert.fail("no chat");
  const sent = newsOf(1, "news", 3_000);
  store.recordNote({ ...posted(sent, 10), chat, files: [] });
  store.markPosted(sent, 3_050, () => {});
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
  store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000);

  const allow = failWrites(db, "DELETE", "roles");
  assert.throws(() => store.discardUnboundChat(MANAGER), /forced failure/);
  assert.notEqual(store.chatOf(MANAGER), null, "the ticket stays with its role");

  allow();
  store.discardUnboundChat(MANAGER);
  assert.equal(store.chatOf(MANAGER), null);
  assert.equal(z.number().parse(db.prepare("SELECT COUNT(*) FROM roles WHERE json_extract(role, '$.kind') = 'chat'").pluck().get()), 0);

  store.bindTicket(store.ensureChatTicket(MANAGER, "rm-chat-codex", 3_000).ticket, "thr_chat", 3_100);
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

// A question on an issue asked while the manager's chat is bound owes the chat one line pointing to
// it (model/chat/news/pointer.ts), for as long as it is open; the line is kept only as it posts.

/** MANAGER with its chat bound, and an issue on its board; `chat` false: no chat. */
function withIssue({ chat }: { chat: boolean }) {
  const fresh = freshStore();
  if (chat) fresh.store.bindTicket(fresh.store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000).ticket, "thr_chat", 2_100);
  const issue = filedIssue(fresh.store, MANAGER, newIssue(), 2_200);
  const ask = (issueId: IssueId | null, at = 3_000) => fresh.store.insertDecision(MANAGER, { question: "Cap images at 640px?", context: null, details: null, options: [], recommended: null, issueId }, [], at);
  return { ...fresh, issue, ask };
}

const pointerTo = (asked: Parameters<typeof pointerOf>[2], n: number) => pointerOf("regional-manager", MANAGER, asked, noteIdSchema.parse(`reply-6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9c${String(n).padStart(2, "0")}`));

test("only a question on an issue, asked while the chat is bound, owes a pointer, while it is open", () => {
  const none = withIssue({ chat: false });
  none.ask(none.issue.id);
  assert.deepEqual([none.store.owedPointers(MANAGER), none.store.managersWithNewsWaiting()], [[], []], "no chat: nothing new");

  const { store, issue, ask } = withIssue({ chat: true });
  ask(null);
  const [onIssue, answered] = [ask(issue.id, 3_100), ask(issue.id, 3_200)];
  store.settleDecision(MANAGER, answered.id, { kind: "answered", text: "Yes", source: { kind: "feed" }, at: 3_300 });

  assert.deepEqual(store.owedPointers(MANAGER).map(({ id }) => id), [onIssue.id], "not the one on no issue, nor the answered one");
  assert.deepEqual(store.managersWithNewsWaiting(), [MANAGER]);
});

test("a pointer whose write fails shows nothing, and leaves its question owed; the retry posts it once, and a second pointer to it can't be kept", () => {
  const { db, store, issue, ask } = withIssue({ chat: true });
  ask(issue.id);
  const [owed] = store.owedPointers(MANAGER);
  const pointer = pointerTo(owed ?? assert.fail("nothing owed"), 1);
  const shown: string[] = [];

  const allow = failWrites(db, "INSERT", "chat_notes");
  assert.throws(() => store.markPosted(pointer, 4_000, () => shown.push("pointer")), /forced failure/);
  assert.deepEqual([shown, store.owedPointers(MANAGER)], [[], [owed]], "nothing shown, still owed");

  allow();
  store.markPosted(pointer, 4_000, () => shown.push("pointer"));
  assert.deepEqual(shown, ["pointer"]);
  assert.deepEqual([store.waitingNotes(MANAGER), store.owedPointers(MANAGER), store.managersWithNewsWaiting()], [[], [], []]);
  assert.deepEqual([store.notes([pointer.id]), store.messageOf(pointer.id)], [[pointer], pointer.id], "read back whole, a message of its own");

  const again = pointerTo(owed, 2);
  assert.throws(() => store.markPosted(again, 5_000, () => shown.push("again")), /UNIQUE/);
  assert.deepEqual(shown, ["pointer"], "a question is pointed to once");
});
