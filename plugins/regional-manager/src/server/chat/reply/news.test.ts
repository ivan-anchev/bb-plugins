import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { noteTag } from "../../../contract.ts";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { failWrites } from "../../store/test-store.ts";
import { coordinating, ISSUE, issueIn, settled, textOf } from "../../test-harness.ts";
import { asShown } from "../fake-desk.ts";

// Every note of news is a message of its own, in a turn of its own that asks for the user's attention,
// so bb pushes it: read or not, nothing joins an earlier message. It goes out at once, unless a message
// of the user's is being answered: then it waits, and goes out after the answer as that turn closes,
// one message per crew_reply, in order. Driven as bb drives the plugin: the user reads the chat (bb's
// experimental_thread.read), a wake's turn calls crew_reply, and bb counts a desk's turn as asking for
// attention a moment after it lands.

const MINUTE = 60_000;

/** A started manager with its chat on, which the user read and then left. */
async function chatting() {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.readChat(chatThreadId);
  /** The chat's turns after its first, which only says it opened: each one's messages, and whether it ended. */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ messages, end }) => ({ messages: messages.map(({ text }) => asShown(text)), ended: end !== null }));
  /** `minutes` pass, then a wake's turn writes `note` with crew_reply and ends; what crew_reply answered. */
  const wake = async (minutes: number, note: { summary: string; details?: string }) => {
    kit.clock.now += minutes * MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    const said = textOf(await kit.call("crew_reply", note, workThreadId));
    await kit.idle(workThreadId, null);
    await settled();
    return said;
  };
  /** `minutes` pass, then the user opens the chat and moves in it. */
  const read = async (minutes: number) => {
    kit.clock.now += minutes * MINUTE;
    await kit.readChat(chatThreadId);
  };
  /** What the directive draws for the chat's last message, read as the app reads it. */
  const opened = async () => (await kit.rpc.chatNotes({ ids: idsIn(turns().at(-1)?.messages.at(-1) ?? "") }))?.message;
  const waiting = () => kit.store.waitingNotes(coordinatorId).map(({ summary }) => summary);
  /** A note's id, by its summary as the store keeps it. */
  const idOf = (summary: string) => z.string().parse(storage.db.prepare("SELECT id FROM chat_notes WHERE summary = ?").pluck().get(summary));
  /** Files an issue on the manager's board; its id. */
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  /** When the chat last asked for the user's attention: bb pushes as it does. */
  const attention = () => kit.thread(chatThreadId).latestAttentionAt;
  return { kit, db: storage.db, coordinatorId, workThreadId, chatThreadId, turns, wake, read, opened, waiting, idOf, filed, attention };
}

const idsIn = (message: string): NoteId[] => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(message)?.[1]);
const lead = (message: string | undefined): string | undefined => message?.split("\n\n")[0];

const SENT = /^Sent to the user's chat as a new message\./;
const QUEUED = "Queued: it goes out in a few seconds, as a message of its own, spaced from the chat's last message so each gets its own push. Nothing more is needed from you for it. Write nothing more here, and finish only your bookkeeping.";
/** Long enough for every waiting note to go out, each 2.5 s after the turn before it ended. */
const RELEASED = 30_000;
const KEPT = "Kept, not sent yet: a message of the user's waits on your answer, so this goes out after that answer, as a message of its own, once its turn closes. Nothing more is needed from you for it. Write nothing more here, and finish only your bookkeeping.";

test("with the chat read, a wake's news goes out at once as a message of its own, with its time under it", async () => {
  const { kit, turns, wake, opened, idOf } = await chatting();

  assert.equal(await wake(5, { summary: "BBP-12 merged." }), "Sent to the user's chat as a new message. Write nothing more here, and finish only your bookkeeping.");

  assert.deepEqual(turns(), [{ messages: [`BBP-12 merged.\n\n::rm-notes{ids="${idOf("BBP-12 merged.")}"}`], ended: true }]);
  const shown = await opened();
  assert.equal(shown?.kind, "note");
  assert.deepEqual(shown?.kind === "note" ? shown.news : null, { at: kit.clock.now, about: null }, "news shows when it was written");
  assert.deepEqual(kit.desks.problems(), []);
});

test("with the user away, two updates on separate wakes, while the first is still unread, post as two messages, each in a turn of its own that asks for the user's attention, so each pushes", async () => {
  const { kit, chatThreadId, turns, wake, opened, waiting, attention } = await chatting();
  const before = attention();

  assert.match(await wake(10, { summary: "BBP-12 merged." }), SENT);
  const first = attention();
  assert.ok(first > before, "the first asks for the user's attention: bb pushes it");
  assert.equal(kit.isRead(chatThreadId), false, "and the user hasn't read it");

  assert.match(await wake(10, { summary: "BBP-14's CI is green." }), SENT);
  assert.ok(attention() > first, "the second asks again: a push of its own");

  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [[["BBP-12 merged."], true], [["BBP-14's CI is green."], true]], "two messages, each in a turn of its own");
  assert.equal((await opened())?.kind, "note", "the last message holds its own note alone, no rows");
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("two pieces of news back to back, the first still unread, post two messages whose turns end at least 2.5 s apart, as bb's push plugin pushes only the last of the turns that end within 2 s", async () => {
  const { kit, workThreadId, chatThreadId, turns, waiting, attention } = await chatting();
  kit.clock.now += MINUTE;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-12 merged." }, workThreadId)), SENT);
  await settled();
  const first = attention();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.equal(kit.isRead(chatThreadId), false, "the first is unread");
  assert.equal(textOf(await kit.call("crew_reply", { summary: "BBP-14 merged." }, workThreadId)), QUEUED);
  assert.deepEqual([turns().length, waiting()], [1, ["BBP-14 merged."]], "it waits for its turn to end far enough after the first");

  await kit.elapse(2_000);
  assert.equal(turns().length, 1, "2 s on, it still waits");
  await kit.elapse(500);
  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [[["BBP-12 merged."], true], [["BBP-14 merged."], true]]);
  assert.equal(attention() - first, 2_500, "its turn ended 2.5 s after the first's, each asking for the user's attention");
  assert.deepEqual(waiting(), []);
});

test("a reload cancels the delivery a queued note waited on, and the tick after it posts the note once", async () => {
  const { kit, workThreadId, turns, waiting } = await chatting();
  kit.clock.now += MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-12 merged." }, workThreadId)), SENT);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.equal(textOf(await kit.call("crew_reply", { summary: "BBP-14 merged." }, workThreadId)), QUEUED);
  assert.equal(kit.pendingTimers(), 1);

  kit.reload();
  assert.equal(kit.pendingTimers(), 0, "the old plugin's delivery is cancelled with it");
  await kit.elapse(2_500);
  await kit.tick();
  await settled();

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-14 merged."]]);
  assert.deepEqual(waiting(), []);
});

test("about and now from a manager whose session still has the old crew_reply are taken as plain news: a message of its own, about nothing", async () => {
  const { kit, turns, wake, opened, db, idOf } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });

  assert.match(await wake(10, { summary: "BBP-9 needs your call.", ...{ about: "BBP-9", now: true } }), SENT);

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-9 needs your call."]]);
  const shown = await opened();
  assert.deepEqual(shown?.kind === "note" ? shown.news?.about : shown, null);
  assert.deepEqual(db.prepare("SELECT urgency, about FROM chat_notes WHERE id = ?").get(idOf("BBP-9 needs your call.")), { urgency: "news", about: null });
});

test("news after a message that isn't news, such as an answer, posts a new message", async () => {
  const { kit, workThreadId, chatThreadId, turns, wake } = await chatting();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await settled();
  await kit.call("crew_reply", { summary: "Yes." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.match(await wake(10, { summary: "BBP-12 merged." }), SENT);

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["Yes."], ["BBP-12 merged."]]);
});

test("a post whose store write fails shows nothing and leaves the note waiting; the tick posts it once, as a message of its own", async () => {
  const { kit, db, workThreadId, chatThreadId, turns, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  const restore = failWrites(db, "UPDATE", "chat_notes");

  await assert.rejects(kit.call("crew_reply", { summary: "BBP-14 merged." }, workThreadId), /forced failure/);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual([waiting(), turns().length], [["BBP-14 merged."], 1], "kept, and nothing shown");

  restore();
  await kit.tick();
  await settled();
  assert.deepEqual(waiting(), []);
  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-14 merged."]]);
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), []);
  assert.deepEqual(kit.desks.problems(), []);
});

// News waits only while a turn holds it: the user's message being read, or a question's card.

/** The user sends a message, queued behind a wake's turn, and each of `notes` is a crew_reply of a wake while it waits; each is kept. */
async function keptWhileAsked(chat: Awaited<ReturnType<typeof chatting>>, notes: readonly { summary: string }[], text = "Is BBP-15 next?") {
  const { kit, workThreadId, chatThreadId } = chat;
  kit.clock.now += MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }]);
  await settled();
  for (const [n, note] of notes.entries()) {
    if (n > 0) await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    assert.equal(textOf(await kit.call("crew_reply", note, workThreadId)), KEPT);
    await kit.idle(workThreadId, null);
    await settled();
  }
}

/** Two updates kept while the user's message waits on the manager. The message is still queued. */
async function twoWaiting() {
  const chat = await chatting();
  await chat.wake(10, { summary: "BBP-12 merged." });
  await keptWhileAsked(chat, [{ summary: "0.57.0 is out." }, { summary: "BBP-14's CI is green." }]);
  assert.deepEqual(chat.waiting(), ["0.57.0 is out.", "BBP-14's CI is green."]);
  return chat;
}

/** bb sends the user's queued message to the work thread. */
async function dispatched({ kit, workThreadId }: Awaited<ReturnType<typeof chatting>>) {
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("the user's message waits in the queue"));
  await settled();
}

/** The chat's turns after its first, each who opened it, its messages whole, and whether it ended. */
const shownTurns = ({ kit, chatThreadId }: { kit: Awaited<ReturnType<typeof chatting>>["kit"]; chatThreadId: string }) =>
  kit.desks.turns(chatThreadId).slice(1).map(({ by, messages, end }) => ({ by, messages: messages.map(({ text }) => asShown(text)), ended: end !== null }));

/** How many messages the chat shows after its first. */
const messagesOf = (chat: Parameters<typeof shownTurns>[0]): number => shownTurns(chat).flatMap(({ messages }) => messages).length;

/** Each turn after the first's opener and its messages' first paragraphs. */
const leads = (chat: Parameters<typeof shownTurns>[0]) => shownTurns(chat).map(({ by, messages }) => [by, messages.map(lead)]);

test("news written while the user's message is answered posts after the answer, as that turn closes: one message per crew_reply, in order, each in a turn of its own ending 2.5 s after the one before, so each pushes; the answer carries none of it", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting, idOf, attention } = chat;
  await dispatched(chat);

  const answer = textOf(await kit.call("crew_reply", { summary: "Yes, once BBP-14 merges.", details: "## Order\n\nBBP-14, then BBP-15." }, workThreadId));
  assert.match(answer, /^Posted in the user's chat\./);
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "still waiting while the user's turn is open");
  await kit.idle(workThreadId, null);
  await settled();
  const answered = attention();
  assert.deepEqual(leads(chat).slice(1), [["user", ["Yes, once BBP-14 merges."]]], "the news waits 2.5 s after the answer's turn ends");
  await kit.elapse(2_500);
  assert.deepEqual([leads(chat).slice(2), attention() - answered], [[["desk", ["0.57.0 is out."]]], 2_500]);
  await kit.elapse(2_500);
  assert.deepEqual([leads(chat).slice(2), attention() - answered], [[["desk", ["0.57.0 is out."]], ["desk", ["BBP-14's CI is green."]]], 5_000]);

  assert.deepEqual(shownTurns(chat), [
    { by: "desk", messages: [`BBP-12 merged.\n\n::rm-notes{ids="${idOf("BBP-12 merged.")}"}`], ended: true },
    { by: "user", messages: [`Yes, once BBP-14 merges.\n\n::rm-notes{ids="${idOf("Yes, once BBP-14 merges.")}"}`], ended: true },
    { by: "desk", messages: [`0.57.0 is out.\n\n::rm-notes{ids="${idOf("0.57.0 is out.")}"}`], ended: true },
    { by: "desk", messages: [`BBP-14's CI is green.\n\n::rm-notes{ids="${idOf("BBP-14's CI is green.")}"}`], ended: true },
  ]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("news after an answer posts its own message", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId } = chat;
  await dispatched(chat);
  await kit.call("crew_reply", { summary: "Yes." }, workThreadId);
  await kit.idle(workThreadId, null);
  await kit.elapse(RELEASED);

  assert.match(await chat.wake(10, { summary: "BBP-16 merged." }), SENT);
  assert.deepEqual(leads(chat).slice(-4), [["user", ["Yes."]], ["desk", ["0.57.0 is out."]], ["desk", ["BBP-14's CI is green."]], ["desk", ["BBP-16 merged."]]]);
});

test("with a second message of the user's queued, each answer goes alone, and the news waits for the second's turn to close", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, chatThreadId, waiting } = chat;
  await dispatched(chat);
  await kit.desks.send(chatThreadId, [{ type: "text", text: "And BBP-16?", mentions: [] }]);
  await settled();
  assert.match(textOf(await kit.call("crew_reply", { summary: "Yes." }, workThreadId)), /^Posted/);

  await kit.idle(workThreadId, null);
  await dispatched(chat);
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "the turn waits on the second message");
  await kit.call("crew_reply", { summary: "After it." }, workThreadId);
  await kit.idle(workThreadId, null);
  await kit.elapse(RELEASED);

  assert.deepEqual(leads(chat).slice(1), [["user", ["Yes.", "After it."]], ["desk", ["0.57.0 is out."]], ["desk", ["BBP-14's CI is green."]]]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a user's turn that ends on the fallback, with no crew_reply, releases the waiting news as that turn closes, each a message of its own", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting } = chat;
  await dispatched(chat);

  await kit.idle(workThreadId, "Yes, once BBP-14 merges.");
  await kit.elapse(RELEASED);

  assert.deepEqual(leads(chat).slice(1), [["user", ["Yes, once BBP-14 merges."]], ["desk", ["0.57.0 is out."]], ["desk", ["BBP-14's CI is green."]]]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer while a question's card the manager asked holds the user's turn: the news kept meanwhile goes out after it, above the card, each a message of its own", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, chatThreadId, waiting } = chat;
  await dispatched(chat);
  await kit.call("crew_ask_user", { question: "Digest at 09:00 or 17:00?", options: ["09:00", "17:00"] }, workThreadId);
  await settled();

  await kit.call("crew_reply", { summary: "I asked when." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  await kit.tick();
  await settled();
  assert.deepEqual(waiting(), []);
  const shown = shownTurns(chat).slice(1);
  assert.deepEqual(shown.map(({ by, messages, ended }) => [by, messages.map(lead), ended]), [["user", ["I asked when.", "0.57.0 is out.", "BBP-14's CI is green."], false]], "the answer, then the news, while the card still holds the turn");
  assert.deepEqual(kit.pushes(), [
    { title: "Migrate the webhook service", body: "0.57.0 is out.", threadId: chatThreadId },
    { title: "Migrate the webhook service", body: "BBP-14's CI is green.", threadId: chatThreadId },
  ], "the card's turn doesn't end, so bb pushes none of them: each gets a push of its own");
  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();

  assert.deepEqual(shownTurns(chat).slice(1).map(({ messages, ended }) => [messages.length, ended]), [[3, true]], "the card's turn closes with nothing more");
  assert.deepEqual(kit.desks.problems(), []);
});

test("with bb's push plugin off, news shown above a card still shows, and the push it couldn't send is logged", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting } = chat;
  await dispatched(chat);
  await kit.call("crew_ask_user", { question: "Digest at 09:00 or 17:00?", options: ["09:00", "17:00"] }, workThreadId);
  await settled();
  kit.pushRefusal.error = new Error("No rpc push-notifications notifications.send: the plugin is disabled");

  await kit.idle(workThreadId, "I asked when.");
  await settled();

  assert.deepEqual(waiting(), []);
  assert.deepEqual(shownTurns(chat).slice(1).map(({ messages }) => messages.map(lead)), [["0.57.0 is out.", "BBP-14's CI is green."]]);
  assert.deepEqual(kit.pushes(), []);
  assert.equal(kit.warnings().filter((line) => line.includes("the plugin is disabled")).length, 2, "each push it couldn't send is logged");
});

test("news kept while the user's message is read stays kept under the card the manager asked meanwhile; as that work turn ends with the question as its answer, it goes out above the card at once", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting } = chat;
  await dispatched(chat);
  await kit.call("crew_ask_user", { question: "Digest at 09:00 or 17:00?", options: ["09:00", "17:00"] }, workThreadId);
  await settled();
  await kit.tick();
  await settled();
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "the user's message still waits on its answer");

  await kit.idle(workThreadId, "I asked when.");
  await settled();

  assert.deepEqual(waiting(), []);
  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages, ended }) => [by, messages.map(lead), ended]),
    [["user", ["0.57.0 is out.", "BBP-14's CI is green."], false]],
    "no fallback, as the question spoke for the turn; the news above the card, which still holds the turn",
  );
  assert.deepEqual(kit.pushes().map(({ body }) => body), ["0.57.0 is out.", "BBP-14's CI is green."], "a push of its own for each");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a closing delivery whose second message fails to post shows the first once and leaves the second waiting; the tick posts it once", async () => {
  const chat = await chatting();
  const { kit, db, workThreadId, waiting, idOf } = chat;
  await chat.wake(10, { summary: "BBP-12 merged." });
  await keptWhileAsked(chat, [{ summary: "BBP-9 failed twice." }, { summary: "BBP-4 needs your call." }]);
  await dispatched(chat);
  const restore = failWrites(db, "UPDATE", "chat_notes", `NEW.id = '${idOf("BBP-4 needs your call.")}'`);

  await kit.call("crew_reply", { summary: "All green but BBP-9." }, workThreadId);
  await kit.idle(workThreadId, null);
  await kit.elapse(RELEASED);
  assert.deepEqual(waiting(), ["BBP-4 needs your call."], "the first posted, the second waits");

  restore();
  await kit.tick();
  await settled();
  assert.deepEqual(waiting(), []);
  assert.deepEqual(leads(chat).slice(1), [["user", ["All green but BBP-9."]], ["desk", ["BBP-9 failed twice."]], ["desk", ["BBP-4 needs your call."]]], "each once");
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer whose emit throws, or whose write fails, leaves the reply unrecorded and the news waiting; the manager's retry posts the answer, and the news follows as its turn closes", async () => {
  const chat = await twoWaiting();
  const { kit, db, workThreadId, chatThreadId, coordinatorId, waiting } = chat;
  // why counted in the store: a reply recorded for the work turn would refuse the retry as already said.
  const replied = () => db.prepare("SELECT COUNT(*) FROM chat_replies").pluck().get();
  await dispatched(chat);
  const before = replied();

  kit.desks.failNextEmit(chatThreadId, "bb is gone");
  await assert.rejects(kit.call("crew_reply", { summary: "Yes." }, workThreadId), /bb is gone/);
  const restore = failWrites(db, "INSERT", "chat_notes");
  await assert.rejects(kit.call("crew_reply", { summary: "Yes." }, workThreadId), /forced failure/);
  restore();
  assert.deepEqual([waiting(), replied(), shownTurns(chat).at(-1)?.messages], [["0.57.0 is out.", "BBP-14's CI is green."], before, []], "nothing kept, nothing shown");

  assert.match(textOf(await kit.call("crew_reply", { summary: "Yes." }, workThreadId)), /^Posted in the user's chat\./);
  await kit.idle(workThreadId, null);
  await kit.elapse(RELEASED);

  assert.deepEqual(leads(chat).slice(1), [["user", ["Yes."]], ["desk", ["0.57.0 is out."]], ["desk", ["BBP-14's CI is green."]]]);
  assert.deepEqual(kit.store.waitingNotes(coordinatorId), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("turning the chat off first posts its waiting news in the chat, each note a message of its own, in order, then closes the chat", async () => {
  const chat = await twoWaiting();
  const { kit, coordinatorId, waiting } = chat;

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.deepEqual(waiting(), []);
  assert.deepEqual(shownTurns(chat).flatMap(({ messages }) => messages.map(lead)).slice(-2), ["0.57.0 is out.", "BBP-14's CI is green."]);
  assert.equal(kit.store.chatOf(coordinatorId), null, "and the chat is off");
});

test("turning the chat off with nothing waiting posts nothing", async () => {
  const { kit, coordinatorId, turns, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.equal(turns().length, 2);
  assert.equal(kit.store.chatOf(coordinatorId), null);
});

test("turning the chat off whose waiting news fails to post is refused and changes nothing; once the store takes it, a second try posts each note once and closes the chat", async () => {
  const chat = await twoWaiting();
  const { kit, db, coordinatorId, chatThreadId, waiting } = chat;
  const before = messagesOf(chat);
  const restore = failWrites(db, "UPDATE", "chat_notes");

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), { code: "conflict", message: /^The news waiting in its chat couldn't be posted there, so the chat stays on\. Try again: / });

  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "still waiting");
  assert.notEqual(kit.store.chatOf(coordinatorId), null, "and the chat still on");
  restore();
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: false }), { threadId: kit.store.coordinator(coordinatorId)?.workThreadId });
  assert.deepEqual(waiting(), []);
  assert.equal(kit.store.chatOf(coordinatorId), null);
  assert.equal(messagesOf(chat), before + 2, "each note shows once");
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), [], "under a key bb never drew: bb would draw a key again as a second message");
});

test("turning the chat off whose close fails after its news posted is refused; a second try closes it and posts nothing again", async () => {
  const chat = await twoWaiting();
  const { kit, db, coordinatorId, waiting } = chat;
  const before = messagesOf(chat);
  const restore = failWrites(db, "UPDATE", "coordinators");

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), /forced failure/);

  assert.deepEqual(waiting(), [], "the news went out");
  assert.notEqual(kit.store.chatOf(coordinatorId), null, "the chat stayed on");
  restore();
  await kit.rpc.setChat({ coordinatorId, on: false });
  assert.equal(kit.store.chatOf(coordinatorId), null);
  assert.equal(messagesOf(chat), before + 2, "posted once");
});

test("a second crew_reply in a work turn that already replied is refused as such", async () => {
  const { kit, workThreadId, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-15 handed off." }, workThreadId)), SENT);

  const second = await kit.call("crew_reply", { summary: "BBP-9 needs your call." }, workThreadId);

  assert.match(textOf(second), /^crew_reply is refused: you already replied this turn/);
});

test("news kept while the user's message was on its way goes out at the next tick once bb refuses that message", async () => {
  const { kit, workThreadId, chatThreadId, turns, waiting } = await chatting();
  kit.clock.now += MINUTE;
  const refuse = await kit.desks.refused(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const kept = textOf(await kit.call("crew_reply", { summary: "BBP-9 needs your call." }, workThreadId));
  await kit.idle(workThreadId, null);
  await settled();
  assert.equal(kept, KEPT, "the message on its way holds it for that message's turn");
  assert.deepEqual(waiting(), ["BBP-9 needs your call."]);

  refuse();
  await kit.tick();
  await settled();

  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [[["BBP-9 needs your call."], true]]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

/** A message of the user's past what bb reads back in one answer (8 MiB, bb 0.52). */
const OVERSIZED = [{ type: "text" as const, text: "a".repeat(8 * 1024 * 1024), mentions: [] }];

test("a message past what bb reads back (8 MiB) is never passed on: the chat says why at once, and news after it goes out", async () => {
  const { kit, chatThreadId, turns, wake, waiting } = await chatting();
  const sends = kit.sent().length;

  await kit.desks.send(chatThreadId, OVERSIZED);
  await settled();

  assert.deepEqual(kit.sent().slice(sends), [], "the work thread never holds it, so every read of its requests stays under bb's cap");
  assert.deepEqual(turns(), [{ messages: ["I couldn't pass that on to my work thread: your message is 8.0 MiB, and bb reads one back only under 8 MiB. Send it in parts, or attach it as a file."], ended: true }]);

  assert.match(await wake(10, { summary: "BBP-12 merged." }), /^Sent/);
  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]).at(-1), [["BBP-12 merged."], true]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("bb's notice after a message past what bb reads back is still taken, so news goes out at once", async () => {
  const { kit, chatThreadId, turns, wake } = await chatting();
  await kit.desks.send(chatThreadId, OVERSIZED);
  await settled();

  await kit.desks.notice(chatThreadId, "thr_x is now a child of this thread.");
  await settled();

  assert.match(await wake(10, { summary: "BBP-9 needs your call." }), /^Sent/);
  assert.equal(lead(turns().at(-1)?.messages[0]), "BBP-9 needs your call.");
  assert.deepEqual(kit.desks.problems(), []);
});
