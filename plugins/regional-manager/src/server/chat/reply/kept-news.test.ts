import assert from "node:assert/strict";
import { test } from "node:test";
import { failWrites } from "../../testing/test-store.ts";
import { settled, textOf } from "../../testing/helpers.ts";
import { asShown } from "../../testing/fake-bb/desk.ts";
import { MINUTE, COMPLETED, chatting, lead, SENT, KEPT } from "../../testing/chat/news.ts";

// News kept while a message of the user's is answered goes out after the answer, each note a
// message of its own, as that turn closes or a question's card is left holding it; and all of it
// goes out as the Chat switch goes off.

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

/** The chat's turns after its first, each who opened it, its messages whole, and how it ended (null: still open). */
const shownTurns = ({ kit, chatThreadId }: { kit: Awaited<ReturnType<typeof chatting>>["kit"]; chatThreadId: string }) =>
  kit.desks.turns(chatThreadId).slice(1).map(({ by, messages, end }) => ({ by, messages: messages.map(({ text }) => asShown(text)), end: end?.status ?? null }));

/** How many messages the chat shows after its first. */
const messagesOf = (chat: Parameters<typeof shownTurns>[0]): number => shownTurns(chat).flatMap(({ messages }) => messages).length;

/** Each turn after the first's opener and its messages' first paragraphs. */
const leads = (chat: Parameters<typeof shownTurns>[0]) => shownTurns(chat).map(({ by, messages }) => [by, messages.map(lead)]);

test("news written while the user's message is answered posts after the answer, as that turn closes: one message per crew_reply, in order, each in a turn of its own; the answer carries none of it", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting, idOf } = chat;
  await dispatched(chat);

  const answer = textOf(await kit.call("crew_reply", { summary: "Yes, once BBP-14 merges.", details: "## Order\n\nBBP-14, then BBP-15." }, workThreadId));
  assert.match(answer, /^Posted in the user's chat\./);
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "still waiting while the user's turn is open");
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(shownTurns(chat), [
    { by: "desk", messages: [`BBP-12 merged.\n\n::rm-notes{ids="${idOf("BBP-12 merged.")}"}`], end: COMPLETED },
    { by: "user", messages: [`Yes, once BBP-14 merges.\n\n::rm-notes{ids="${idOf("Yes, once BBP-14 merges.")}"}`], end: COMPLETED },
    { by: "desk", messages: [`0.57.0 is out.\n\n::rm-notes{ids="${idOf("0.57.0 is out.")}"}`], end: COMPLETED },
    { by: "desk", messages: [`BBP-14's CI is green.\n\n::rm-notes{ids="${idOf("BBP-14's CI is green.")}"}`], end: COMPLETED },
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
  await settled();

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
  await settled();

  assert.deepEqual(leads(chat).slice(1), [["user", ["Yes.", "After it."]], ["desk", ["0.57.0 is out."]], ["desk", ["BBP-14's CI is green."]]]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a user's turn that ends on the fallback, with no crew_reply, releases the waiting news as that turn closes, each a message of its own", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting } = chat;
  await dispatched(chat);

  await kit.idle(workThreadId, "Yes, once BBP-14 merges.");
  await settled();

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
  assert.deepEqual(shown.map(({ by, messages, end }) => [by, messages.map(lead), end]), [["user", ["I asked when.", "0.57.0 is out.", "BBP-14's CI is green."], null]], "the answer, then the news, while the card still holds the turn");
  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();

  assert.deepEqual(shownTurns(chat).slice(1).map(({ messages, end }) => [messages.length, end]), [[3, COMPLETED]], "the card's turn closes with nothing more");
  assert.deepEqual(kit.desks.problems(), []);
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
    shownTurns(chat).slice(1).map(({ by, messages, end }) => [by, messages.map(lead), end]),
    [["user", ["0.57.0 is out.", "BBP-14's CI is green."], null]],
    "no fallback, as the question spoke for the turn; the news above the card, which still holds the turn",
  );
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
  await settled();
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
  await settled();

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
