import assert from "node:assert/strict";
import { test } from "node:test";
import { failWrites } from "../../testing/test-store.ts";
import { settled, textOf } from "../../testing/helpers.ts";
import { MINUTE, COMPLETED, chatting, lead, SENT, KEPT } from "../../testing/chat/news.ts";

// Every note of news is a message of its own, in a turn of its own, which bb's push plugin handles
// like any turn: nothing joins an earlier message. It goes out as it is written, unless a message of
// the user's is being answered: then it waits, and goes out after the answer as that turn closes, one
// message per crew_reply, in order. Driven as bb drives the plugin: a wake's turn calls crew_reply.

test("a wake's news goes out at once as a message of its own, with its time under it", async () => {
  const { kit, turns, wake, opened, idOf } = await chatting();

  assert.equal(await wake(5, { summary: "BBP-12 merged." }), "Sent to the user's chat as a new message. Write nothing more here, and finish only your bookkeeping.");

  assert.deepEqual(turns(), [{ messages: [`BBP-12 merged.\n\n::rm-notes{ids="${idOf("BBP-12 merged.")}"}`], end: COMPLETED }]);
  const shown = await opened();
  assert.equal(shown?.kind, "note");
  assert.deepEqual(shown?.kind === "note" ? shown.news : null, { at: kit.clock.now, about: null }, "news shows when it was written");
  assert.deepEqual(kit.desks.problems(), []);
});

test("two updates on separate wakes post as two messages, each in a turn of its own that completes, as any turn bb pushes", async () => {
  const { kit, turns, wake, opened, waiting } = await chatting();

  assert.match(await wake(10, { summary: "BBP-12 merged." }), SENT);
  assert.match(await wake(10, { summary: "BBP-14's CI is green." }), SENT);

  assert.deepEqual(turns().map(({ messages, end }) => [messages.map(lead), end]), [[["BBP-12 merged."], COMPLETED], [["BBP-14's CI is green."], COMPLETED]], "two messages, each in a turn of its own");
  assert.equal((await opened())?.kind, "note", "the last message holds its own note alone, no rows");
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("two pieces of news back to back, with no pause between the wakes, post two messages, each in a turn of its own that completes", async () => {
  const { kit, workThreadId, turns, waiting } = await chatting();
  kit.clock.now += MINUTE;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-12 merged." }, workThreadId)), SENT);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-14 merged." }, workThreadId)), SENT);

  assert.deepEqual(turns().map(({ messages, end }) => [messages.map(lead), end]), [[["BBP-12 merged."], COMPLETED], [["BBP-14 merged."], COMPLETED]]);
  assert.deepEqual(waiting(), []);
});

test("about and now from a manager whose session still has the old crew_reply are taken as plain news: a message of its own, about nothing", async () => {
  const { turns, wake, opened, db, idOf } = await chatting();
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

  assert.deepEqual(turns().map(({ messages, end }) => [messages.map(lead), end]), [[["BBP-9 needs your call."], COMPLETED]]);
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
  assert.deepEqual(turns(), [{ messages: ["I couldn't pass that on to my work thread: your message is 8.0 MiB, and bb reads one back only under 8 MiB. Send it in parts, or attach it as a file."], end: "failed" }], "failed, so bb's Continue sends it again");

  assert.match(await wake(10, { summary: "BBP-12 merged." }), /^Sent/);
  assert.deepEqual(turns().map(({ messages, end }) => [messages.map(lead), end]).at(-1), [["BBP-12 merged."], COMPLETED]);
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
