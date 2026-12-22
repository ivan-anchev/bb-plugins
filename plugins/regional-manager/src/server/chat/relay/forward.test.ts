import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinating } from "../../testing/flows.ts";
import { harness } from "../../testing/harness.ts";
import { newThreadRequest, settled, textOf } from "../../testing/helpers.ts";
import { OPENED, chatting, answered, textsOf, leadsOf, newsTurn, stalePosts } from "../../testing/chat/relay.ts";

test("turning the chat on spawns it on the desk of the manager's provider, hides the work thread, opens the manager there and wakes it with the chat's rules; again, it answers with the same chat", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });

  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });

  assert.deepEqual([kit.thread(chatThreadId).providerId, kit.thread(chatThreadId).title, kit.thread(chatThreadId).environmentId], ["rm-chat-claude-code", "Migrate the webhook service", null]);
  assert.equal(kit.thread(workThreadId).visibility, "hidden");
  assert.deepEqual([kit.store.coordinator(coordinatorId)?.threadId, kit.store.coordinator(coordinatorId)?.workThreadId], [chatThreadId, workThreadId]);
  assert.deepEqual(textsOf(kit.desks.turns(chatThreadId)), [{ by: "desk", user: [], messages: [OPENED], end: { status: "completed", error: null } }], "the spawn's own message is shown to nobody");
  assert.ok(kit.invalidated().includes("coordinators"));
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, workThreadId));
  assert.match(caughtUp, /### The user gave you a chat\n\n[^\n]+ This thread becomes your work thread, where your history stays: the user can open it from the chat, but nothing you write here reaches the chat\. Your words reach them only through crew_reply\. Until your next session, these rules add "How you reach the user"[^\n]*\n\n## How you reach the user\n- This thread is your work thread\./);
  assert.match(kit.configurationFor(workThreadId, {}).instructions ?? "", /## How you reach the user/, "its next session gets the chat's rules");

  const spawned = kit.spawned();
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: true }), { threadId: chatThreadId });
  assert.equal(kit.spawned(), spawned, "nothing more spawned");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a message is forwarded to the work thread as sent, its image and file included; the chat shows Working until the work turn that read it ends, with the one crew_reply in it", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds } = await chatting();
  const image = { type: "localImage" as const, path: "/attachments/prj_1/shot.png" };
  const file = { type: "localFile" as const, path: "/attachments/prj_1/build.log" };

  await send("Why did BBP-3's CI fail?", image, file);
  assert.deepEqual(kit.sent().at(-1), { threadId: workThreadId, input: [{ type: "text", text: "Why did BBP-3's CI fail?", mentions: [] }, image, file], mode: "queue-if-active" });
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Why did BBP-3's CI fail?"], messages: [], end: null }], "Working");

  assert.match(await reply("A flaky test; I've asked its agent to pin it."), /^Posted in the user's chat\./);
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Why did BBP-3's CI fail?"], messages: ["A flaky test; I've asked its agent to pin it."], end: null }], "still Working: the work turn goes on");

  await workEnds("I've sent you this in your chat.");
  assert.deepEqual(textsOf(turns()), [answered("Why did BBP-3's CI fail?", ["A flaky test; I've asked its agent to pin it."])], "the text after crew_reply is never posted");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a work turn that read the message and failed ends the chat's turn as failed, with the reason bb announced though its turn/completed gives none; bb's Continue retries that work turn by its request, whose end answers it", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, workEnds } = await chatting();
  await send("Start BBP-9");

  await kit.turnFailed(workThreadId, "Rate limited");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: [], end: { status: "failed", error: "Rate limited" } }]);

  const sends = kit.sent().length;
  await kit.desks.retry(chatThreadId);
  await settled();
  assert.equal(kit.retried().length, 1);
  assert.equal(kit.sent().length, sends, "nothing sent anew: bb retries the failed work turn");
  assert.equal(kit.thread(workThreadId).status, "active");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: [], end: null }, "Working while the retried turn runs");
  await workEnds("Started.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Started."], end: { status: "completed", error: null } });
  assert.deepEqual(kit.desks.problems(), []);
});

test("bb's Continue after a wake came since the failed message, whether the wake completed or failed, sends the user's message again as they wrote it, and its answer closes the turn", async () => {
  for (const wakeFails of [false, true]) {
    const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
    await send("Start BBP-9");
    await kit.turnFailed(workThreadId, "Rate limited");
    await wake();
    if (wakeFails) await kit.turnFailed(workThreadId, "Overloaded");
    else await workEnds("Recovered.");
    const sends = kit.sent().length;

    await kit.desks.retry(chatThreadId);
    await settled();

    assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Start BBP-9", mentions: [] }], mode: "queue-if-active" }], "the message, not the wake, goes again");
    await workEnds("Started.");
    assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Started."], end: { status: "completed", error: null } });
    assert.deepEqual(kit.desks.problems(), []);
  }
});

test("a wake failing with the user's message queued behind it ends the chat's turn as failed with bb's reason, leaving the message in bb's queue; Continue retries the wake by its request, and the message's work turn then answers it", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  const sends = kit.sent().length;

  await kit.turnFailed(workThreadId, "Overloaded");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "failed", error: "Overloaded" } }]);
  assert.deepEqual(kit.queued(workThreadId), [queued], "bb holds a failed thread's queue, and the relay sends nothing from it");
  assert.equal(kit.thread(workThreadId).status, "error");

  await kit.desks.retry(chatThreadId);
  await settled();
  assert.equal(kit.retried().length, 1);
  assert.equal(kit.sent().length, sends, "bb retries the wake; nothing is sent anew");
  assert.equal(kit.thread(workThreadId).status, "active");
  await workEnds("Done with the wake.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: [], end: null }, "Working: the message waits behind the retried wake, whose words aren't posted");

  await kit.dispatch(queued ?? assert.fail("not queued"));
  await settled();
  await workEnds("All green.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["All green."], end: { status: "completed", error: null } });
  assert.deepEqual(kit.desks.problems(), []);
});

test("the first of two queued messages failing ends the chat's turn once, as failed, with the second still queued; after Continue both are answered, in order", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Is BBP-2 blocked?");
  await send("And BBP-3?");
  const [first, second] = kit.queued(workThreadId);
  await workEnds("Done with the wake.");
  await kit.dispatch(first ?? assert.fail("not queued"));
  await settled();

  await kit.turnFailed(workThreadId, "Rate limited");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?", "And BBP-3?"], messages: [], end: { status: "failed", error: "Rate limited" } }]);
  assert.deepEqual(kit.queued(workThreadId), [second]);

  await kit.desks.retry(chatThreadId);
  await settled();
  await workEnds("BBP-2 isn't blocked.");
  assert.equal(turns().at(-1)?.end, null, "still Working: the second message isn't read yet");
  await kit.dispatch(second ?? assert.fail("not queued"));
  await settled();
  await workEnds("BBP-3 is.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["BBP-2 isn't blocked.", "BBP-3 is."], end: { status: "completed", error: null } });
});

test("bb's Continue after a new message bb refused never retries an older failure, and sends nothing: it says the message never reached the manager, which takes it sent again", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");
  await kit.turnFailed(workThreadId, "Rate limited");
  kit.sends.failure = { threadId: workThreadId, error: new Error("bb is restarting"), taken: false };
  await send("Start BBP-10");
  kit.sends.failure = null;
  const sends = kit.sent().length;

  await kit.desks.retry(chatThreadId);
  await settled();

  assert.deepEqual([kit.retried(), kit.sent().length], [[], sends]);
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Your message never reached me, so Continue sent nothing to my work thread. Send it again to pass it on."], end: { status: "completed", error: null } });
  await send("Start BBP-10");
  assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Start BBP-10", mentions: [] }], mode: "queue-if-active" }]);
  assert.equal(turns().at(-1)?.end, null, "Working on the message sent again");
});

test("a thread the user started on a desk, no manager's chat, answers that nothing reads it, and forwards nothing", async () => {
  const { kit } = await chatting();
  const sends = kit.sent().length;

  const threadId = await kit.startedOnDesk("rm-chat-codex", "Hi");
  await settled();

  assert.deepEqual(textsOf(kit.desks.turns(threadId)), [{ by: "user", user: ["Hi"], messages: ["This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it."], end: { status: "completed", error: null } }]);
  assert.equal(kit.sent().length, sends);
  assert.deepEqual(kit.desks.problems(), []);
});

for (const [providerId, model, deskId] of [
  ["claude-code", "opus", "rm-chat-claude-code"],
  ["codex", "gpt-default", "rm-chat-codex"],
] as const) {
  test(`a ${providerId} manager on Max reasoning gets its chat on ${deskId}: each desk declares every level its provider runs`, async () => {
    const kit = harness();
    const { coordinatorId } = await kit.startManager("Webhooks", { request: { ...newThreadRequest("Webhooks"), providerId, model, reasoningLevel: "max" } });

    const { threadId } = await kit.rpc.setChat({ coordinatorId, on: true });

    assert.deepEqual([kit.thread(threadId).providerId, kit.thread(threadId).execution?.reasoningLevel], [deskId, "max"]);
    assert.equal(kit.store.coordinator(coordinatorId)?.threadId, threadId);
  });
}

test("a switch whose chat bb refuses to spawn leaves the manager in its own thread, on its thread rules, untold of any chat; the switch then takes once bb spawns it", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  kit.spawns.answer = "refused";

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: true }));
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, threadId);
  assert.equal(kit.thread(threadId).visibility, "visible");
  assert.doesNotMatch(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/);
  assert.doesNotMatch(textOf(await kit.call("crew_catch_up", {}, threadId)), /The user gave you a chat/);
  assert.match(textOf(await kit.call("crew_reply", { summary: "Hi" }, threadId)), /you have no chat, so the user reads you in this thread/);

  kit.spawns.answer = "thread";
  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, chatThreadId);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /### The user gave you a chat/);
  assert.match(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/);
});

test("after the plugin reloads, a chat's next message resumes its session, restored from the store, and is answered", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, reply, workEnds } = await chatting();

  kit.reload();
  await send("Status?");
  await reply("All green.");
  await workEnds(null);

  assert.deepEqual(kit.desks.sessions().filter(({ threadId }) => threadId === chatThreadId).map(({ call }) => call), ["threadStart", "threadResume"]);
  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.equal(kit.thread(workThreadId).status, "idle");
});

test("the previous turn's idle, delivered after the send answered \"sent\", leaves the chat's turn open and posts nothing", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  kit.endsUnheard(workThreadId, "Nothing for the user.");

  await send("Is BBP-2 blocked?");
  assert.equal(kit.sent().at(-1)?.threadId, workThreadId);
  assert.deepEqual(kit.queued(workThreadId), [], "sent at once: the wake had ended");
  await kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: "Nothing for the user." });
  await settled();
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?"], messages: [], end: null }], "still Working, and the wake's words aren't posted");

  await workEnds("No: its dependency closed.");
  assert.deepEqual(textsOf(turns()), [answered("Is BBP-2 blocked?", ["No: its dependency closed."])]);
});

test("a wake that starts the moment the reading turn ends doesn't hold the chat's turn open, and its words are never posted as the answer", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  await send("What's next?");

  kit.endsUnheard(workThreadId, "Next is BBP-5's review.");
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: "Next is BBP-5's review." });
  await settled();
  assert.deepEqual(textsOf(turns()), [answered("What's next?", ["Next is BBP-5's review."])], "closed on the reading turn's end, with its words, while the wake runs");

  await workEnds("BBP-7 passed; nothing for the user.");
  assert.equal(turns().length, 1, "the wake's end adds nothing");
});

test("two messages sent before either is read: the turn closes after the last one's work turn ends, and a wake's crew_reply meanwhile doesn't count as the answer", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = await chatting();
  await wake();
  await send("Is BBP-2 blocked?");
  await send("And BBP-3?");
  const [first, second] = kit.queued(workThreadId);
  assert.ok(first !== undefined && second !== undefined, "both wait behind the wake");

  await reply("BBP-7 passed.");
  await workEnds("Done with the wake.");
  await kit.dispatch(first);
  await settled();
  await workEnds("BBP-2 isn't blocked.");
  assert.equal(turns()[0]?.end, null, "still Working: the second message isn't read yet");
  await kit.dispatch(second);
  await settled();
  await workEnds("BBP-3 is.");

  assert.deepEqual(leadsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?", "And BBP-3?"], messages: ["BBP-2 isn't blocked.", "BBP-3 is."], end: { status: "completed", error: null } }, newsTurn("BBP-7 passed.")]);
});

test("a wake failing with a message queued, then Continue, whose retry bb queues and gives up on: the chat's turn ends failed with bb's reason", async () => {
  const chat = await chatting();
  const { kit, workThreadId, chatThreadId, turns, send, wake } = chat;
  await wake();
  await send("Status?");
  await kit.turnFailed(workThreadId, "Overloaded");
  kit.retryDeliveries.queued = true;

  await kit.desks.retry(chatThreadId);
  await settled();
  const [message, retry] = kit.queued(workThreadId);
  assert.ok(message !== undefined && retry !== undefined, "the retry waits in the queue");
  assert.equal(turns().at(-1)?.end, null, "Working on Continue");
  kit.exhaust(retry);
  await kit.tick();

  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: [], end: { status: "failed", error: "The provider exited before the turn started" } });
  assert.deepEqual(stalePosts(chat), []);
});

test("Send now on the chat's queued message in the work thread's queue, which bb steers into the running wake: the wake's reply answers it, once", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Which tree did I name last?");

  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"), { steer: true });
  await settled();
  await reply("You last named Oak.");
  await workEnds("You last named Oak.");
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [answered("Which tree did I name last?", ["You last named Oak."])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("Send now on the chat's queued message once the wake ended: it is answered once", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Status?");
  await workEnds("Done with the wake.");

  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  await settled();
  await reply("All green.");
  await workEnds("Told the user.");
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("a message held in the queue after an earlier one was steered into a running turn and answered: its turn posts only its own answer, nothing of the earlier turn's", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("first");
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"), { steer: true });
  await settled();
  await reply("Compass");
  await workEnds("old work detail");
  kit.sends.held.add(workThreadId);

  await send("second");
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  await settled();
  await reply("Cedar");
  await workEnds("new work detail");

  assert.deepEqual(textsOf(turns()), [answered("first", ["Compass"]), answered("second", ["Cedar"])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("Send now on a second message while the first's work turn runs, and that shared turn ending with no crew_reply: its words are posted once", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, workEnds } = chat;
  await send("first");
  await send("second");

  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"), { steer: true });
  await settled();
  await workEnds("shared answer");

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["first", "second"], messages: ["shared answer"], end: { status: "completed", error: null } }]);
});

test("bb's Continue in a chat whose requests bb answers only one at a time (8 MiB): it reads the Continue's request alone, and the message it re-submits only when it sends it again", async () => {
  for (const movedOn of [false, true]) {
    const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
    await send("Start BBP-9");
    await kit.turnFailed(workThreadId, "Rate limited");
    if (movedOn) {
      await wake();
      await workEnds("Recovered.");
    }
    kit.turnEvents.tooLarge = { threadId: chatThreadId, limit: 1 };
    const chatReads = () => kit.turnEvents.reads.filter(({ threadId, type }) => threadId === chatThreadId && type === "client/turn/requested").length;
    const before = chatReads();
    const sends = kit.sent().length;

    await kit.desks.retry(chatThreadId);
    await settled();

    assert.equal(chatReads() - before, movedOn ? 2 : 1, movedOn ? "the Continue's request, then the message it re-submits" : "the Continue's request alone");
    if (movedOn) assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Start BBP-9", mentions: [] }], mode: "queue-if-active" }]);
    else assert.equal(kit.retried().length, 1);
    await workEnds("Started.");
    assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Started."], end: { status: "completed", error: null } });
  }
});

test("a short message after a request bb refuses to read as too large (413) is still passed on to the work thread", async () => {
  const { kit, workThreadId, turns, send } = await chatting();
  kit.turnEvents.tooLarge = { threadId: workThreadId, limit: 0 };
  const sends = kit.sent().length;

  await send("Status?");

  assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Status?", mentions: [] }], mode: "queue-if-active" }]);
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: null }]);
});
