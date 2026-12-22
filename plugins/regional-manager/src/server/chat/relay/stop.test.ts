import assert from "node:assert/strict";
import { test } from "node:test";
import { settled } from "../../testing/helpers.ts";
import { chatting, answered, textsOf, stalePosts } from "../../testing/chat/relay.ts";

const stopped = (user: string[], messages: string[] = []) => ({ by: "user", user, messages, end: { status: "interrupted", error: null } });

test("Stop while the manager reads the message stops its work turn and ends the chat's turn as interrupted", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.equal(kit.thread(workThreadId).status, "idle");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: [], end: { status: "interrupted", error: null } }]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("Stop that can't read the queue back after taking the message out ends the chat's turn, says what it couldn't confirm, and leaves the wake running; the wake's end then posts nothing", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Start BBP-9");
  kit.queueDeletes.lost = new Error("bb is unreachable");
  kit.queueReads.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();
  kit.queueDeletes.lost = null;
  kit.queueReads.failure = null;
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  await workEnds("Done with the wake.");

  assert.deepEqual(kit.queued(workThreadId), []);
  assert.deepEqual(textsOf(turns()), [
    { by: "user", user: ["Start BBP-9"], messages: ["I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: bb is unreachable"], end: { status: "interrupted", error: null } },
  ]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("Stop with the message still queued behind a wake takes it back from the work thread, leaves the wake running, and ends the chat's turn as stopped", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Start BBP-9");
  assert.equal(kit.queued(workThreadId).length, 1);

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.queued(workThreadId), [], "taken back");
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: [], end: { status: "interrupted", error: null } }]);
  await workEnds("Done with the wake.");
  assert.equal(turns().length, 1, "the wake's end adds nothing");
  assert.deepEqual(kit.desks.problems(), []);
});

test("Stop with a queued message bb won't take back ends the chat's turn, saying the manager will still read it", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake } = await chatting();
  await wake();
  await send("Start BBP-9");
  kit.queueDeletes.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.equal(kit.queued(workThreadId).length, 1);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: ["I couldn't take back your message from my work thread's queue, so I'll still read it."], end: { status: "interrupted", error: null } }]);
});

test("a message the user removes from the work thread's queue ends its chat turn as stopped, posts nothing (not the answer before it), and stops no work turn", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, workEnds, wake } = chat;
  await send("Name a tree");
  await workEnds("Compass");
  await wake();
  await send("answer with Cedar");
  const [cedar] = kit.queued(workThreadId);

  await kit.userDeletes(cedar ?? assert.fail("not queued"));
  await workEnds("Done with the wake.");
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [answered("Name a tree", ["Compass"]), stopped(["answer with Cedar"])]);
  assert.deepEqual(kit.stopRequests.asked, [], "the wake ran on");
  assert.deepEqual(stalePosts(chat), []);
});

test("Stop on a chat turn whose message the user removed from the work thread's queue, before any settle saw it ended, stops no work turn", async () => {
  const chat = await chatting();
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = chat;
  await send("Name a tree");
  await workEnds("Compass");
  await wake();
  await send("answer with Cedar");
  kit.threadReads.failure = new Error("bb is unreachable");
  await kit.userDeletes(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  assert.equal(turns().at(-1)?.end, null, "no settle read the work thread");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()).at(-1), stopped(["answer with Cedar"]));
  assert.deepEqual(stalePosts(chat), []);
});

test("a queued message bb has claimed, so its queue hides it, leaves the chat Working through a tick on the idle work thread, posting nothing; its answer then closes the turn", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  await workEnds("Done with the wake.");

  kit.claim(queued ?? assert.fail("not queued"));
  await kit.tick();
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: null }]);

  await kit.dispatch(queued);
  await settled();
  await reply("All green.");
  await workEnds("Told the user.");
  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("Stop while the manager reads one message and a second waits queued, with bb unable to confirm the queue: the work turn stops, and the chat says what it couldn't confirm", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");
  await send("And BBP-10");
  kit.queueDeletes.failure = new Error("bb is unreachable");
  kit.queueReads.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, [workThreadId]);
  assert.equal(kit.thread(workThreadId).status, "idle");
  assert.deepEqual(textsOf(turns()), [stopped(["Start BBP-9", "And BBP-10"], ["I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: bb is unreachable"])]);
});

test("Stop after the message's work turn ended, its end unread as bb's status read failed, and a wake started: the wake runs on, and the chat shows the turn's words", async () => {
  const chat = await chatting();
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = chat;
  await send("first");
  kit.threadReads.failNext = [new Error("bb is unreachable")];
  await workEnds("first words");
  await wake();
  assert.equal(turns().at(-1)?.end, null, "Working: no settle read the turn's end");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()), [answered("first", ["first words"])]);
});

test("Stop with bb's queue unreachable, after the first message's turn ended unread and a wake started: no stop reaches the wake, the chat says what it couldn't confirm, and the turn ends stopped", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = await chatting();
  await send("first");
  await send("second");
  kit.queueReads.failure = new Error("queue unavailable");
  kit.queueDeletes.failure = new Error("queue unavailable");
  kit.threadReads.failNext = [new Error("bb is unreachable")];
  await workEnds("first words");
  await wake();

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()).at(-1), stopped(["first", "second"], ["I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: queue unavailable"]));
});

test("Stop as bb has given up on the first of two queued messages: the second is taken back too, and nothing runs after", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds, wake } = await chatting();
  await wake();
  await send("first");
  await send("second");
  await workEnds("Done with the wake.");
  kit.exhaust(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.queued(workThreadId), []);
  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "idle");
});

test("Stop as bb has given up on an older queued message while the work turn reads a newer one: that work turn stops", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds, wake } = await chatting();
  await wake();
  await send("first");
  await workEnds("Done with the wake.");
  kit.exhaust(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  await send("second");
  assert.equal(kit.thread(workThreadId).status, "active", "bb sent the second at once");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, [workThreadId]);
  assert.equal(kit.thread(workThreadId).status, "idle");
});

test("Stop as bb has given up on a queued message it then refuses to delete: the chat says it couldn't take that message out of the work thread's queue", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = await chatting();
  await wake();
  await send("first");
  await workEnds("Done with the wake.");
  kit.exhaust(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  kit.queueDeletes.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.equal(kit.queued(workThreadId).length, 1);
  assert.deepEqual(textsOf(turns()), [
    { by: "user", user: ["first"], messages: [], end: { status: "failed", error: "The provider exited before the turn started" } },
    { by: "desk", user: [], messages: ["bb gave up sending your message, and I couldn't take it out of my work thread's queue: bb is unreachable"], end: { status: "completed", error: null } },
  ]);
});

test("Stop while bb can't read the work thread's requests: no stop reaches the work thread, and the chat says it couldn't confirm what the work turn reads", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");
  kit.turnEvents.failType = { type: "client/turn/requested", error: new Error("bb is unreachable") };

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "left running");
  assert.deepEqual(textsOf(turns()), [stopped(["Start BBP-9"], ["I couldn't confirm whether my work turn is reading your message, so I left it running: bb is unreachable"])]);
});
