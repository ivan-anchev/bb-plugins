import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryStorage } from "../../testing/memory-storage.ts";
import { coordinating } from "../../testing/flows.ts";
import { isRefusal, settled, textOf } from "../../testing/helpers.ts";
import { OPENED, chatting, answered, textsOf, leadsOf, newsTurn, stalePosts } from "../../testing/chat/relay.ts";

test("a second crew_reply in one work turn is refused and shows nothing; the next work turn may reply again", async () => {
  const { kit, turns, send, reply, workEnds, wake } = await chatting();
  await send("Status?");
  await reply("All green.");

  const second = await kit.call("crew_reply", { summary: "Also, BBP-4 merged." }, kit.store.coordinators()[0]?.workThreadId ?? "");
  assert.ok(isRefusal(second));
  assert.match(textOf(second), /you already replied this turn/);
  await workEnds(null);
  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);

  await wake();
  assert.match(await reply("BBP-4 merged."), /^Sent/, "the user read the answer, so news goes out at once");
  assert.equal(turns().length, 2);
});

test("crew_reply on a wake, with no message of the user's open and the chat read, posts a turn of its own; a wake with no crew_reply shows nothing at all", async () => {
  const { kit, turns, reply, workEnds, wake } = await chatting();

  await wake();
  await workEnds("Nothing changed for the user.");
  assert.deepEqual(turns(), [], "a quiet wake leaves no row");

  await wake();
  await reply("[BBP-12](/plugins/regional-manager/regional-managers/issue/x/BBP-12) passed. Merging is yours.");
  assert.deepEqual(leadsOf(turns()), [newsTurn("[BBP-12](/plugins/regional-manager/regional-managers/issue/x/BBP-12) passed. Merging is yours.")]);
  await workEnds("Sent.");
  assert.equal(turns().length, 1, "the wake's end adds nothing");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a refused crew_reply followed by an accepted one shows only the accepted one", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds } = await chatting();
  await send("Can BBP-14 ship?");

  assert.ok(isRefusal(await kit.call("crew_reply", { summary: "- yes\n- behind the flag" }, workThreadId)));
  assert.match(await reply("Yes, behind the flag."), /^Posted/);
  await workEnds("Sent.");

  assert.deepEqual(textsOf(turns()), [answered("Can BBP-14 ship?", ["Yes, behind the flag."])]);
});

test("a wake's refused crew_reply is no answer to a message sent after it: that message's turn posts its own words", async () => {
  const { kit, workThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  assert.ok(isRefusal(await kit.call("crew_reply", { summary: "a".repeat(301) }, workThreadId)));
  await workEnds(null);

  await send("Status?");
  await workEnds("All green.");

  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
});

test("crew_reply from a manager with no chat is refused, and its advice holds: the thread it writes in is the one the user opens", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });

  const refused = await kit.call("crew_reply", { summary: "Hello" }, threadId);
  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), /you have no chat, so the user reads you in this thread\. Write your reply here/);
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, threadId, "the user opens the manager's own thread");
  assert.doesNotMatch(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/, "its rules say it writes to the user in its thread");
});

test("a provider's own question in a chat manager's work thread is declined at once, telling it to ask with crew_ask_user leaving out issue, and its turn goes on", async () => {
  const { kit, workThreadId, send } = await chatting();
  await send("Pick the digest time for me");

  await kit.ask(workThreadId, { kind: "user_question", questions: [{ id: "q1", prompt: "09:00 or 17:00?", shortLabel: "Time", multiSelect: false, allowFreeText: true, required: true, options: [] }] });
  await settled();

  const [declined] = kit.askAnswers.answered;
  assert.equal(declined?.threadId, workThreadId);
  assert.match(declined?.freeText ?? "", /Nothing in this thread reaches the user's chat[^]*ask them with crew_ask_user, leaving out issue: it shows in their chat as a question card/);
  assert.deepEqual([kit.thread(workThreadId).hasPendingInteraction, kit.thread(workThreadId).status], [false, "active"]);
});

test("a manager with no chat keeps its provider's question for the user, who reads its thread", async () => {
  const { kit, threadId } = await coordinating({ verify: false });

  await kit.ask(threadId, { kind: "user_question", questions: [{ id: "q1", prompt: "09:00 or 17:00?", shortLabel: "Time", multiSelect: false, allowFreeText: true, required: true, options: [] }] });
  await settled();

  assert.deepEqual(kit.askAnswers.answered, []);
  assert.equal(kit.thread(threadId).hasPendingInteraction, true);
});

test("after the plugin reloads, a chat turn bb ended is forgotten: the next reply is a turn of its own, under a key never used before", async () => {
  const { kit, chatThreadId, turns, send, reply } = await chatting();
  await send("Status?");

  kit.reload();
  await kit.desks.recover(chatThreadId);
  await reply("All green.");

  assert.deepEqual(leadsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "interrupted", error: null } }, newsTurn("All green.")]);
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("crew_reply on a wake before the chat's first turn gave it a provider session is refused, since bb would drop the message, and taken once it has one", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  kit.desks.firstTurns.holding = true;
  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const early = await kit.call("crew_reply", { summary: "Hello" }, workThreadId);
  assert.ok(isRefusal(early));
  assert.match(textOf(early), /nothing was sent: your chat hasn't opened yet[^]*Call crew_reply again in a minute with the same note\./);
  assert.deepEqual(kit.desks.turns(chatThreadId), []);

  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  assert.match(textOf(await kit.call("crew_reply", { summary: "Hello" }, workThreadId)), /^Sent/, "the refusal's advice works");
  assert.deepEqual(leadsOf(kit.desks.turns(chatThreadId)).map(({ messages }) => messages), [[OPENED], ["Hello"]]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("each reply is recorded with the work turn it was written in, and the message that started that turn, recorded just before it, where the work thread opens on it", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();
  await kit.call("crew_reply", { summary: "All green." }, workThreadId);

  const work = kit.thread(workThreadId);
  const [shown] = kit.desks.turns(chatThreadId).at(-1)?.messages ?? [];
  const rows = storage.db.prepare("SELECT r.id, chat_thread_id AS chat, work_thread_id AS work, work_turn_seq AS turn, n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id").all();
  assert.deepEqual(rows, [{ id: shown?.key, chat: chatThreadId, work: workThreadId, turn: work.turns.at(-1), anchor: (work.turns.at(-1) ?? 0) - 1 }], "the chat's message is keyed by the reply's id");
  assert.match(shown?.key ?? "", /^reply-[0-9a-f-]{36}$/);
});

test("a reply on a wake, whose message the work thread shows nobody, is anchored on its turn's last words once that turn ends, and the read of its message is refreshed; one whose turn said nothing is left unanchored, never on an earlier turn's words", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  await kit.chatOn(coordinatorId);
  const anchors = () => storage.db.prepare("SELECT n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id ORDER BY r.at, r.rowid").all();

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);
  assert.deepEqual(anchors(), [{ anchor: null }], "the wake's message isn't shown, so nothing yet");
  await kit.idle(workThreadId, "I told the user BBP-4 merged.");
  await settled();
  const [lastWords] = kit.thread(workThreadId).messages.slice(-1);
  assert.deepEqual(anchors(), [{ anchor: lastWords?.seq }]);
  const [anchored] = storage.db.prepare("SELECT id FROM chat_replies").pluck().all();
  assert.deepEqual(kit.invalidated().filter((tag) => tag.startsWith("note:")), [`note:${String(anchored)}`], "its row re-reads, and offers the action");

  kit.clock.now += 1;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-5 merged." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(anchors(), [{ anchor: lastWords?.seq }, { anchor: null }], "the wake's turn showed nothing, so it opens the work thread at its end");
  assert.deepEqual(kit.invalidated().filter((tag) => tag.startsWith("note:")), [`note:${String(anchored)}`], "a message of its own, with no anchor to refresh");

  kit.clock.now += 1;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-6 merged." }, workThreadId);
  await kit.idle(workThreadId, "I told the user BBP-6 merged.");
  await settled();
  assert.deepEqual(anchors().at(-1), { anchor: kit.thread(workThreadId).messages.at(-1)?.seq });
  const third = storage.db.prepare("SELECT id FROM chat_replies ORDER BY at DESC, rowid DESC").pluck().get();
  assert.deepEqual(kit.invalidated().filter((tag) => tag.startsWith("note:")).slice(1), [`note:${String(third)}`], "its own message re-reads, and offers the action");
});

test("Codex's own question form in a chat manager's work thread is submitted at once with the directions, which bb's Codex plugin passes to the manager", async () => {
  const { kit, workThreadId } = await chatting();

  await kit.ask(workThreadId, { kind: "plugin", title: "09:00 or 17:00?", data: { questions: [{ title: "09:00 or 17:00?", options: ["09:00", "17:00"] }, { title: "Daily?", options: null }] } }, { kind: "plugin", pluginId: "provider-codex", rendererId: "async-question" });
  await settled();

  const [answered] = kit.askAnswers.answered;
  assert.equal(answered?.how, "submit");
  assert.match(answered?.freeText ?? "", /^Nothing in this thread reaches the user's chat[^]*ask them with crew_ask_user, leaving out issue[^]*\nNothing in this thread reaches the user's chat/, "each of its two questions gets the directions");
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

test("a work turn's end whose events can't be read leaves the chat's turn Working, posting nothing, until bb reads them again; a reply left unanchored is anchored at a later turn's end", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  const anchors = () => storage.db.prepare("SELECT n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id ORDER BY r.at, r.rowid").all();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);

  kit.turnEvents.failure = new Error("bb is unreachable");
  await kit.idle(workThreadId, "Told the user BBP-4 merged.");
  kit.turnEvents.failure = null;
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();
  kit.turnEvents.failure = new Error("bb is unreachable");
  await kit.idle(workThreadId, "All green.");
  await settled();
  assert.deepEqual(textsOf(kit.desks.turns(chatThreadId)).at(-1), { by: "user", user: ["Status?"], messages: [], end: null }, "a failed read posts nothing and closes nothing");
  assert.deepEqual(anchors(), [{ anchor: null }]);

  kit.turnEvents.failure = null;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(leadsOf(kit.desks.turns(chatThreadId)).slice(-2), [newsTurn("BBP-4 merged."), answered("Status?", ["All green."])], "the news went out as it was written; once bb reads again, the next signal shows the answer");
  assert.deepEqual(anchors(), [{ anchor: kit.thread(workThreadId).messages.find(({ text }) => text === "Told the user BBP-4 merged.")?.seq }]);
});

test("a work thread's turn ends announced while a reply's anchor is searched for ask for one more search, never a second at once", async () => {
  const { kit, workThreadId, wake } = await chatting();
  await wake();
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);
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
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);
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
  assert.deepEqual(storage.db.prepare("SELECT n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id").all(), [{ anchor: lastWords }]);
});

test("a reply that arrives before any settle saw its message's dispatch is shown once, and the turn's end adds no \"ended without a reply\"", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  await workEnds("Done with the wake.");

  await kit.dispatch(queued ?? assert.fail("not queued"), { silently: true });
  await reply("All green.");
  await kit.emit("message.dispatched", { entry: { id: queued, threadId: workThreadId } });
  await settled();
  await workEnds(null);

  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("a second message's reply, before its dispatch is heard and with the first's end unread once, comes after the first message's words", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds } = chat;
  await send("first");
  await send("second");
  const [second] = kit.queued(workThreadId);
  kit.threadReads.failNext = [new Error("bb is unreachable")];
  await workEnds("first words");

  await kit.dispatch(second ?? assert.fail("not queued"), { silently: true });
  await reply("second answer");
  await kit.emit("message.dispatched", { entry: { id: second, threadId: workThreadId } });
  await settled();
  await workEnds(null);
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["first", "second"], messages: ["first words", "second answer"], end: { status: "completed", error: null } }]);
  assert.deepEqual(stalePosts(chat), []);
});
