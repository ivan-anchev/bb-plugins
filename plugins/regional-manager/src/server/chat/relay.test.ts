import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryStorage } from "../memory-storage.ts";
import { bbHttpError, coordinating, harness, isRefusal, newThreadRequest, settled, textOf } from "../test-harness.ts";
import type { ShownTurn } from "./fake-desk.ts";

const OPENED = "I'll talk with you here from now on. What I do between your messages stays in my work thread: open it with Work thread, above the composer.";
const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";

/** A started Claude Code manager with its chat on, idle: its work thread read the update that says so. */
async function chatting() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  /** The chat's turns after its first, which only says it opened. */
  const turns = (): ShownTurn[] => kit.desks.turns(chatThreadId).slice(1);
  /** The user sends `text`, and whatever the relay does with it has run. */
  const send = async (text: string, ...attached: { type: "localImage" | "localFile"; path: string }[]) => {
    await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }, ...attached]);
    await settled();
  };
  const reply = async (text: string) => textOf(await kit.call("crew_reply", { text }, workThreadId));
  /** The work thread's turn ends with `lastWords` as its final text, and the relay has run on it. */
  const workEnds = async (lastWords: string | null) => {
    await kit.idle(workThreadId, lastWords);
    await settled();
  };
  /** A wake from the plugin starts a work turn. */
  const wake = async () => {
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    await settled();
  };
  return { kit, coordinatorId, workThreadId, chatThreadId, turns, send, reply, workEnds, wake };
}

const answered = (user: string, messages: string[], end: ShownTurn["end"] = { status: "completed", error: null }) => ({ by: "user", user: [user], messages, end });
const textsOf = (turns: ShownTurn[]) => turns.map(({ by, user, messages, end }) => ({ by, user, messages: messages.map(({ text }) => text), end }));

test("turning the chat on spawns it on the desk of the manager's provider, hides the work thread, opens the manager there and wakes it with the chat's rules; again, it answers with the same chat", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });

  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });

  assert.deepEqual([kit.thread(chatThreadId).providerId, kit.thread(chatThreadId).title, kit.thread(chatThreadId).environmentId], ["rm-chat-claude-code", "Migrate the webhook service", null]);
  assert.equal(kit.thread(workThreadId).visibility, "hidden");
  assert.deepEqual([kit.store.coordinator(coordinatorId)?.threadId, kit.store.coordinator(coordinatorId)?.workThreadId], [chatThreadId, workThreadId]);
  assert.deepEqual(textsOf(kit.desks.turns(chatThreadId)), [{ by: "desk", user: [], messages: [OPENED], end: { status: "completed", error: null } }], "the spawn's own message is shown to nobody");
  assert.ok(kit.invalidated().includes("coordinators"));
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, workThreadId));
  assert.match(caughtUp, /### The user gave you a chat\n\n[^\n]+ Until your next session, these rules replace "How you write to the user"[^\n]*\n\n## How you reach the user\n- The user never sees this thread\./);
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

test("a second crew_reply in one work turn is refused and shows nothing; the next work turn may reply again", async () => {
  const { kit, turns, send, reply, workEnds, wake } = await chatting();
  await send("Status?");
  await reply("All green.");

  const second = await kit.call("crew_reply", { text: "Also, BBP-4 merged." }, kit.store.coordinators()[0]?.workThreadId ?? "");
  assert.ok(isRefusal(second));
  assert.match(textOf(second), /you already replied this turn/);
  await workEnds(null);
  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);

  await wake();
  assert.match(await reply("BBP-4 merged."), /^Posted/);
  assert.equal(turns().length, 2);
});

test("crew_reply on a wake, with no message of the user's open, posts a turn of its own; a wake with no crew_reply shows nothing at all", async () => {
  const { kit, turns, reply, workEnds, wake } = await chatting();

  await wake();
  await workEnds("Nothing changed for the user.");
  assert.deepEqual(turns(), [], "a quiet wake leaves no row");

  await wake();
  await reply("[BBP-12](/plugins/regional-manager/regional-managers/issue/x/BBP-12) passed. Merging is yours.");
  assert.deepEqual(textsOf(turns()), [{ by: "desk", user: [], messages: ["[BBP-12](/plugins/regional-manager/regional-managers/issue/x/BBP-12) passed. Merging is yours."], end: { status: "completed", error: null } }]);
  await workEnds("Sent.");
  assert.equal(turns().length, 1, "the wake's end adds nothing");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a message's work turn that ends with neither crew_reply nor crew_end_turn posts its last words; with none, one notice pointing at the work thread; crew_end_turn posts nothing", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();

  await send("What's next?");
  await workEnds("Next is BBP-5's review.");
  await send("And after?");
  await workEnds(null);
  await send("Thanks");
  await kit.call("crew_end_turn", { reason: "Thanks needs no answer" }, workThreadId);
  await workEnds("Ok.");

  assert.deepEqual(textsOf(turns()), [answered("What's next?", ["Next is BBP-5's review."]), answered("And after?", [NO_WORDS]), answered("Thanks", [])]);
});

test("a message queued behind a wake waits in the chat turn: the wake's reply and end leave it open, and the work turn that reads it answers it", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = await chatting();
  await wake();

  await send("Is BBP-2 blocked?");
  const [queued] = kit.queued(workThreadId);
  assert.ok(queued !== undefined, "the message waits behind the wake");
  await reply("BBP-7 passed.");
  await workEnds("Done with the wake.");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?"], messages: ["BBP-7 passed."], end: null }], "still Working: the message isn't read yet");

  await kit.dispatch(queued);
  await settled();
  await workEnds("No: its dependency closed.");
  assert.deepEqual(textsOf(turns()), [answered("Is BBP-2 blocked?", ["BBP-7 passed.", "No: its dependency closed."])], "the wake's reply didn't answer the message, so the reading turn's words are posted");
});

test("Stop while the manager reads the message stops its work turn and ends the chat's turn as interrupted", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.equal(kit.thread(workThreadId).status, "idle");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: [], end: { status: "interrupted", error: null } }]);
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

const failedNote = (reason: string) => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;

test("three wakes failing in a row add one row to the chat, with bb's reason; a completed work turn ends the streak, and the next failure adds another", async () => {
  const { kit, workThreadId, turns, wake, workEnds } = await chatting();

  for (const reason of ["Overloaded", "Overloaded", "Rate limited"]) {
    await wake();
    await kit.turnFailed(workThreadId, reason);
  }
  const failure = { by: "desk", user: [], messages: [failedNote("Overloaded")], end: { status: "completed", error: null } };
  assert.deepEqual(textsOf(turns()), [failure], "a row of the plugin's, not bb's failed turn, whose Continue would send the user's last message again");

  await wake();
  await workEnds("Recovered.");
  await wake();
  await kit.turnFailed(workThreadId, "Overloaded");
  assert.deepEqual(textsOf(turns()), [failure, failure]);
  assert.deepEqual(kit.desks.problems(), []);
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

test("bb's Continue after a new message never retries an older failure: it sends the new message, which bb refused, again", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");
  await kit.turnFailed(workThreadId, "Rate limited");
  kit.sends.failure = { threadId: workThreadId, error: new Error("bb is restarting"), taken: false };
  await send("Start BBP-10");
  kit.sends.failure = null;
  const sends = kit.sent().length;

  await kit.desks.retry(chatThreadId);
  await settled();

  assert.deepEqual(kit.retried(), []);
  assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Start BBP-10", mentions: [] }], mode: "queue-if-active" }]);
  assert.equal(turns().at(-1)?.end, null, "Working on the message sent again");
});

test("a fallback whose last words bb can't read (413) closes the turn saying it ended without a reply, and a turn that replied never reads them", async () => {
  const { kit, turns, send, reply, workEnds } = await chatting();
  const lastWordsReads = () => kit.turnEvents.reads.filter(({ type, afterSeq }) => type === "item/completed" && afterSeq !== null).length;
  kit.turnEvents.failType = { type: "item/completed", error: bbHttpError(413, "event_data_too_large", "Event data too large") };

  await send("Status?");
  await workEnds("All green.");
  assert.deepEqual(textsOf(turns()), [answered("Status?", [NO_WORDS])]);

  kit.turnEvents.failType = null;
  const reads = lastWordsReads();
  await send("And BBP-3?");
  await reply("BBP-3 is blocked.");
  await workEnds("I told the user.");
  assert.equal(lastWordsReads(), reads, "the reply answered it, so its last words are never read");
  assert.deepEqual(textsOf(turns()).at(-1), answered("And BBP-3?", ["BBP-3 is blocked."]));
});

type Chatting = Awaited<ReturnType<typeof chatting>>;
type Kit = Chatting["kit"];
/** The reads the relay makes of bb on a signal, each made to fail and restored. */
const failingReads = {
  status: (kit: Kit, error: Error | null) => void (kit.threadReads.failure = error),
  queue: (kit: Kit, error: Error | null) => void (kit.queueReads.failure = error),
  events: (kit: Kit, error: Error | null) => void (kit.turnEvents.failure = error),
};
/** Ways the work thread moves while the user's message is open: a setup, then the signals one of bb's reads may fail through, and which reads they make. */
const signalled: { name: string; setup(chat: Chatting): Promise<void>; signals(chat: Chatting): Promise<void>; reads: (keyof typeof failingReads)[] }[] = [
  {
    name: "a wake fails with the user's message queued",
    setup: async ({ wake, send }) => {
      await wake();
      await send("Status?");
    },
    signals: ({ kit, workThreadId }) => kit.turnFailed(workThreadId, "Overloaded"),
    reads: ["status", "queue", "events"],
  },
  {
    name: "bb sends the user's queued message, and its turn ends",
    setup: async ({ wake, send, workEnds }) => {
      await wake();
      await send("Status?");
      await workEnds("Done with the wake.");
    },
    signals: async ({ kit, workThreadId, workEnds }) => {
      await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
      await settled();
      await workEnds("All green.");
    },
    reads: ["status", "queue"],
  },
  {
    name: "the user's message's turn ends as a wake starts",
    setup: async ({ send }) => send("Status?"),
    signals: async ({ kit, workThreadId }) => {
      kit.endsUnheard(workThreadId, "All green.");
      await kit.woken(workThreadId, "[Regional Manager] 1 update.");
      await kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: "All green." });
      await settled();
    },
    reads: ["status", "events"],
  },
];

for (const { name, setup, signals, reads } of signalled) {
  test(`a read of bb that fails as ${name} changes nothing; the tick then settles the chat as if none had failed`, async () => {
    const quiet = await chatting();
    await setup(quiet);
    await signals(quiet);
    const expected = textsOf(quiet.turns());
    for (const read of reads) {
      const chat = await chatting();
      await setup(chat);
      const before = textsOf(chat.turns());
      failingReads[read](chat.kit, new Error("bb is unreachable"));
      await signals(chat);
      assert.deepEqual(textsOf(chat.turns()), before, `the ${read} read failing changes nothing`);
      failingReads[read](chat.kit, null);
      await chat.kit.tick();
      assert.deepEqual(textsOf(chat.turns()), expected, `after the ${read} read failed`);
    }
  });
}

test("a queued message bb gave up sending ends the chat's turn at the tick as failed, with bb's reason, and leaves the work thread's queue", async () => {
  const { kit, workThreadId, turns, send, wake } = await chatting();
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  kit.exhaust(queued ?? assert.fail("not queued"));

  await kit.tick();

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "failed", error: "The provider exited before the turn started" } }]);
  assert.deepEqual(kit.queued(workThreadId), []);
});

test("a nested agent's message is never posted as the manager's words: the fallback is the work turn's own last message", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  await send("Run the checks");

  kit.wrote(workThreadId, "I've asked a helper to run them.");
  kit.wrote(workThreadId, "All 40 checks passed.", { nested: true });
  await workEnds(null);

  assert.deepEqual(textsOf(turns()), [answered("Run the checks", ["I've asked a helper to run them."])]);
});

test("the fallback posts the work turn's last words as written, leading spaces included, however many tool calls came after them", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  const code = "    npm test\n    npm run build";

  await send("How do I check it?");
  await workEnds(code);
  await send("And the update?");
  kit.wrote(workThreadId, "Update: the migration runs.", { tools: 150 });
  await workEnds(null);

  assert.deepEqual(textsOf(turns()), [answered("How do I check it?", [code]), answered("And the update?", ["Update: the migration runs."])]);
});

test("Stop that can't read the queue back after taking the message out ends the chat's turn, says what it couldn't confirm, and leaves the wake running; the wake's end then posts nothing", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Start BBP-9");
  kit.queueReads.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();
  kit.queueReads.failure = null;
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  await workEnds("Done with the wake.");

  assert.deepEqual(kit.queued(workThreadId), []);
  assert.deepEqual(textsOf(turns()), [
    { by: "user", user: ["Start BBP-9"], messages: ["I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: bb is unreachable"], end: { status: "interrupted", error: null } },
  ]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("crew_reply from a manager with no chat is refused, and its advice holds: the thread it writes in is the one the user opens", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });

  const refused = await kit.call("crew_reply", { text: "Hello" }, threadId);
  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), /you have no chat, so the user reads you in this thread\. Write your reply here/);
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, threadId, "the user opens the manager's own thread");
  assert.doesNotMatch(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/, "its rules say it writes to the user in its thread");
});

test("a provider's own question in a chat manager's work thread is declined at once, telling it to ask with crew_ask_user, and its turn goes on", async () => {
  const { kit, workThreadId, send } = await chatting();
  await send("Pick the digest time for me");

  await kit.ask(workThreadId, { kind: "user_question", questions: [{ id: "q1", prompt: "09:00 or 17:00?", shortLabel: "Time", multiSelect: false, allowFreeText: true, required: true, options: [] }] });
  await settled();

  const [declined] = kit.askAnswers.answered;
  assert.equal(declined?.threadId, workThreadId);
  assert.match(declined?.freeText ?? "", /The user never sees this thread[^]*ask them with crew_ask_user instead/);
  assert.deepEqual([kit.thread(workThreadId).hasPendingInteraction, kit.thread(workThreadId).status], [false, "active"]);
});

test("a manager with no chat keeps its provider's question for the user, who reads its thread", async () => {
  const { kit, threadId } = await coordinating({ verify: false });

  await kit.ask(threadId, { kind: "user_question", questions: [{ id: "q1", prompt: "09:00 or 17:00?", shortLabel: "Time", multiSelect: false, allowFreeText: true, required: true, options: [] }] });
  await settled();

  assert.deepEqual(kit.askAnswers.answered, []);
  assert.equal(kit.thread(threadId).hasPendingInteraction, true);
});

test("a thread the user started on a desk, no manager's chat, answers that nothing reads it, and forwards nothing", async () => {
  const { kit } = await chatting();
  const sends = kit.sent().length;

  const threadId = await kit.startedOnDesk("rm-chat-codex", "Hi");
  await settled();

  assert.deepEqual(textsOf(kit.desks.turns(threadId)), [{ by: "desk", user: [], messages: ["This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it."], end: { status: "completed", error: null } }]);
  assert.equal(kit.sent().length, sends);
  assert.deepEqual(kit.desks.problems(), []);
});

test("after the plugin reloads, a chat turn bb ended is forgotten: the next reply is a turn of its own, under a key never used before", async () => {
  const { kit, chatThreadId, turns, send, reply } = await chatting();
  await send("Status?");

  kit.reload();
  await kit.desks.recover(chatThreadId);
  await reply("All green.");

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "interrupted", error: null } }, { by: "desk", user: [], messages: ["All green."], end: { status: "completed", error: null } }]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("crew_reply before the chat's first turn gave it a provider session is refused, since bb would drop the message, and taken once it has one", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  kit.desks.firstTurns.holding = true;
  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });

  const early = await kit.call("crew_reply", { text: "Hello" }, workThreadId);
  assert.ok(isRefusal(early));
  assert.match(textOf(early), /your chat is still opening[^]*Call crew_reply again in a moment/);

  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  assert.match(textOf(await kit.call("crew_reply", { text: "Hello" }, workThreadId)), /^Posted/, "the refusal's advice works");
  assert.deepEqual(textsOf(kit.desks.turns(chatThreadId)).map(({ messages }) => messages), [[OPENED], ["Hello"]]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("each reply is recorded with the work turn it was written in, and the message that started that turn, recorded just before it, where the work thread opens on it", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();
  await kit.call("crew_reply", { text: "All green." }, workThreadId);

  const work = kit.thread(workThreadId);
  const [shown] = kit.desks.turns(chatThreadId).at(-1)?.messages ?? [];
  const rows = storage.db.prepare("SELECT id, chat_thread_id AS chat, work_thread_id AS work, work_turn_seq AS turn, anchor_seq AS anchor FROM chat_replies").all();
  assert.deepEqual(rows, [{ id: shown?.key, chat: chatThreadId, work: workThreadId, turn: work.turns.at(-1), anchor: (work.turns.at(-1) ?? 0) - 1 }], "the chat's message is keyed by the reply's id");
  assert.match(shown?.key ?? "", /^reply-[0-9a-f-]{36}$/);
});

test("a reply on a wake, whose message the work thread shows nobody, is anchored on its turn's last words once that turn ends; one whose turn said nothing, on the last message shown before it", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  await kit.chatOn(coordinatorId);
  const anchors = () => storage.db.prepare("SELECT anchor_seq AS anchor FROM chat_replies ORDER BY at, rowid").all();

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { text: "BBP-4 merged." }, workThreadId);
  assert.deepEqual(anchors(), [{ anchor: null }], "the wake's message isn't shown, so nothing yet");
  await kit.idle(workThreadId, "I told the user BBP-4 merged.");
  await settled();
  const [lastWords] = kit.thread(workThreadId).messages.slice(-1);
  assert.deepEqual(anchors(), [{ anchor: lastWords?.seq }]);

  kit.clock.now += 1;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { text: "BBP-5 merged." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(anchors(), [{ anchor: lastWords?.seq }, { anchor: lastWords?.seq }], "the wake's turn said nothing, so it opens on the last words before it");
});

test("Codex's own question form in a chat manager's work thread is submitted at once with the directions, which bb's Codex plugin passes to the manager", async () => {
  const { kit, workThreadId } = await chatting();

  await kit.ask(workThreadId, { kind: "plugin", title: "09:00 or 17:00?", data: { questions: [{ title: "09:00 or 17:00?", options: ["09:00", "17:00"] }, { title: "Daily?", options: null }] } }, { kind: "plugin", pluginId: "provider-codex", rendererId: "async-question" });
  await settled();

  const [answered] = kit.askAnswers.answered;
  assert.equal(answered?.how, "submit");
  assert.match(answered?.freeText ?? "", /^The user never sees this thread[^]*ask them with crew_ask_user instead[^]*\nThe user never sees this thread/, "each of its two questions gets the directions");
  assert.equal(kit.thread(workThreadId).hasPendingInteraction, false);
});

test("an approval the work thread asks for is left for whoever opens it: the chat declines only questions", async () => {
  const { kit, workThreadId } = await chatting();

  await kit.ask(workThreadId, { kind: "approval", availableDecisions: ["allow_once", "deny"], reason: "It runs the tests", subject: { kind: "command", command: "npm test", cwd: null, itemId: "item_1", actions: [], sessionGrant: null } });
  await kit.ask(workThreadId, { kind: "plugin", title: "Pick a file", data: { path: "/work" } }, { kind: "plugin", pluginId: "file-picker", rendererId: "pick" });
  await settled();

  assert.deepEqual(kit.askAnswers.answered, []);
  assert.equal(kit.thread(workThreadId).hasPendingInteraction, true);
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
  assert.match(textOf(await kit.call("crew_reply", { text: "Hi" }, threadId)), /you have no chat, so the user reads you in this thread/);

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

test("a work turn's end whose events can't be read closes the chat's turn saying it ended without a reply, and a reply left unanchored is anchored at a later turn's end", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  const anchors = () => storage.db.prepare("SELECT anchor_seq AS anchor FROM chat_replies ORDER BY at, rowid").all();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { text: "BBP-4 merged." }, workThreadId);

  kit.turnEvents.failure = new Error("bb is unreachable");
  await kit.idle(workThreadId, "Told the user BBP-4 merged.");
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();
  await kit.idle(workThreadId, "All green.");
  await settled();
  assert.deepEqual(textsOf(kit.desks.turns(chatThreadId)).at(-1), answered("Status?", [NO_WORDS]), "the fallback never holds the turn open");
  assert.deepEqual(anchors(), [{ anchor: null }]);

  kit.turnEvents.failure = null;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(anchors(), [{ anchor: kit.thread(workThreadId).messages.find(({ text }) => text === "Told the user BBP-4 merged.")?.seq }]);
});

test("a work thread's turn ends announced while a reply's anchor is searched for ask for one more search, never a second at once", async () => {
  const { kit, workThreadId, wake } = await chatting();
  await wake();
  await kit.call("crew_reply", { text: "BBP-4 merged." }, workThreadId);
  const replyTurn = String(kit.thread(workThreadId).turns.at(-1));
  const searches = () => kit.turnEvents.reads.filter(({ type, afterSeq }) => type === "turn/completed" && afterSeq === replyTurn).length;
  const announced = () => kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: null });
  let release = () => {};
  kit.turnEvents.pending = new Promise<void>((resolve) => (release = resolve));

  for (let n = 0; n < 3; n++) await announced();
  await settled();
  assert.equal(searches(), 1, "one search runs while the other ends wait");
  release();
  kit.turnEvents.pending = null;
  await settled();

  assert.equal(searches(), 2, "the ends announced meanwhile asked for one more pass, which found the reply's turn still running");
});

test("an anchor search that fails while a turn's end asked for another still makes that pass, which anchors the reply", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  await kit.chatOn(coordinatorId);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { text: "BBP-4 merged." }, workThreadId);
  kit.endsUnheard(workThreadId, "Told the user BBP-4 merged.");
  const announced = () => kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: null });
  let release = () => {};
  kit.turnEvents.pending = new Promise<void>((resolve) => (release = resolve));
  kit.turnEvents.failNext = [new Error("bb is unreachable")];

  await announced();
  await announced();
  release();
  kit.turnEvents.pending = null;
  await settled();

  const lastWords = kit.thread(workThreadId).messages.at(-1)?.seq;
  assert.deepEqual(storage.db.prepare("SELECT anchor_seq AS anchor FROM chat_replies").all(), [{ anchor: lastWords }]);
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

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?", "And BBP-3?"], messages: ["BBP-7 passed.", "BBP-2 isn't blocked.", "BBP-3 is."], end: { status: "completed", error: null } }]);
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

