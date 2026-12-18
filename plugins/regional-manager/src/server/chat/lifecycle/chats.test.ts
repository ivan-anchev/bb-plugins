import assert from "node:assert/strict";
import { test } from "node:test";
import { bbHttpError, coordinating, harness, newThreadRequest, settled, startedAgent, textOf } from "../../test-harness.ts";

// A manager's two threads and its crew kept together, through the Chat switch and bb's archive,
// unarchive and delete of the chat, as server.ts wires them, against a fake bb as strict as bb 0.52.

const CLOSED = "This chat is closed, so your manager doesn't read what you send here. Open it from Regional Managers to talk to it.";

/** A started Claude Code manager with one agent, started before its chat, and its chat on. */
async function paired() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const { agentThreadId } = await startedAgent(kit, workThreadId);
  const chatThreadId = await kit.chatOn(coordinatorId);
  return { kit, workThreadId, coordinatorId, agentThreadId, chatThreadId };
}

const states = (kit: Awaited<ReturnType<typeof paired>>["kit"], ...threadIds: string[]) =>
  threadIds.map((id) => {
    const { visibility, parentThreadId, archivedAt, deletedAt } = kit.thread(id);
    return { visibility, parentThreadId, archived: archivedAt !== null, deleted: deletedAt !== null };
  });

test("turning the chat on moves the agents started before it under the chat, the work thread staying their lifecycle owner", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId } = await paired();

  assert.deepEqual(states(kit, agentThreadId, workThreadId), [
    { visibility: "visible", parentThreadId: chatThreadId, archived: false, deleted: false },
    { visibility: "hidden", parentThreadId: null, archived: false, deleted: false },
  ]);
  assert.equal(kit.thread(agentThreadId).spawnedWith.lifecycleOwnerThreadId, workThreadId);
});

test("an agent left under the work thread, as by a chat turned on before this release, is moved under the chat by the next tick; an agent the user moved elsewhere stays", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId } = await paired();
  const { agentThreadId: other } = await startedAgent(kit, workThreadId, { title: "Other work" });
  kit.thread(agentThreadId).parentThreadId = workThreadId;
  kit.thread(other).parentThreadId = "thr_users_own";

  await kit.tick();

  assert.deepEqual([kit.thread(agentThreadId).parentThreadId, kit.thread(other).parentThreadId], [chatThreadId, "thr_users_own"]);
});

test("bb's notice that an agent moved under the chat is answered with nothing there and never reaches the work thread; a message typed in the same words is the user's", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId } = await paired();
  const sent = kit.sent().length;

  await kit.desks.notice(chatThreadId, `@thread:${agentThreadId} is now a child of this thread.`);
  await settled();

  assert.deepEqual(kit.desks.turns(chatThreadId).at(-1), { by: "desk", user: [], messages: [], end: { status: "completed", error: null } }, "an empty turn: no Working, no message");
  assert.equal(kit.sent().length, sent, "nothing forwarded");
  assert.deepEqual(kit.desks.problems(), []);

  await kit.desks.send(chatThreadId, [{ type: "text", text: "[bb system] is what I saw in the work thread. What is it?", mentions: [] }]);
  await settled();
  assert.deepEqual(kit.sent().at(-1)?.threadId, workThreadId, "the user's message is forwarded");
});

test("archiving the chat archives the work thread, and bb's cascade takes the agents; unarchiving the chat unarchives the work thread, and the agents stay archived", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId } = await paired();

  await kit.sidebar.archive(chatThreadId);
  await settled();
  assert.deepEqual(states(kit, chatThreadId, workThreadId, agentThreadId).map(({ archived }) => archived), [true, true, true]);

  await kit.sidebar.unarchive(chatThreadId);
  await settled();
  assert.deepEqual(states(kit, chatThreadId, workThreadId, agentThreadId).map(({ archived }) => archived), [false, false, true]);
  assert.equal(kit.store.coordinators().length, 1, "the manager stays");
});

test("an archive whose event was missed is followed by the next tick", async () => {
  const { kit, workThreadId, chatThreadId } = await paired();
  kit.thread(chatThreadId).archivedAt = 5_000;

  await kit.tick();

  assert.equal(kit.thread(workThreadId).archivedAt !== null, true);
});

test("deleting the chat deletes the work thread, with its agents, and the manager's rows are removed", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId, coordinatorId } = await paired();

  await kit.sidebar.delete(chatThreadId);
  await settled();

  assert.deepEqual(states(kit, workThreadId, agentThreadId).map(({ deleted }) => deleted), [true, true]);
  assert.deepEqual(kit.threadDeletes.asked, [workThreadId]);
  assert.deepEqual([kit.store.coordinator(coordinatorId), kit.store.coordinators()], [null, []]);
});

test("deleting the chat of a manager whose chat was turned off and on again deletes its old chat too", async () => {
  const { kit, workThreadId, chatThreadId: old, coordinatorId } = await paired();
  await kit.rpc.setChat({ coordinatorId, on: false });
  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });

  await kit.sidebar.delete(chatThreadId);
  await settled();

  assert.deepEqual(kit.threadDeletes.asked, [old, workThreadId]);
  assert.deepEqual(states(kit, old, workThreadId).map(({ deleted }) => deleted), [true, true]);
  assert.equal(kit.store.coordinator(coordinatorId), null);
});

test("a chat bb lists as deleted deletes nothing while a read of it fails: only bb answering that it isn't found leads to the delete, at the next tick", async () => {
  const { kit, workThreadId, chatThreadId, coordinatorId } = await paired();
  kit.thread(chatThreadId).deletedAt = 5_000;
  kit.threadReads.byThread.set(chatThreadId, bbHttpError(503, "host_unavailable", "bb is restarting"));

  await kit.tick();
  assert.deepEqual([kit.threadDeletes.asked, kit.thread(workThreadId).deletedAt], [[], null]);
  assert.notEqual(kit.store.coordinator(coordinatorId), null);

  kit.threadReads.byThread.delete(chatThreadId);
  await kit.tick();
  assert.deepEqual(kit.threadDeletes.asked, [workThreadId]);
  await kit.tick();
  assert.equal(kit.store.coordinator(coordinatorId), null, "the agents' pass removed the manager");
});

test("a list of the manager's threads that fails changes nothing, and the tick goes on to the next manager", async () => {
  const { kit, workThreadId, chatThreadId } = await paired();
  kit.thread(chatThreadId).archivedAt = 5_000;
  kit.threadLists.failure = bbHttpError(503, "host_unavailable", "bb is restarting");

  await kit.tick();
  assert.equal(kit.thread(workThreadId).archivedAt, null);

  kit.threadLists.failure = null;
  await kit.tick();
  assert.notEqual(kit.thread(workThreadId).archivedAt, null);
});

test("switching the chat off: the work thread is visible with its agents under it, the chat archived, the manager told so with its thread rules and refused crew_reply; again, it changes nothing", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId, coordinatorId } = await paired();
  const rang = kit.sent().length;

  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: false }), { threadId: workThreadId });

  assert.deepEqual(states(kit, workThreadId, agentThreadId, chatThreadId), [
    { visibility: "visible", parentThreadId: null, archived: false, deleted: false },
    { visibility: "visible", parentThreadId: workThreadId, archived: false, deleted: false },
    { visibility: "visible", parentThreadId: null, archived: true, deleted: false },
  ]);
  assert.deepEqual([kit.store.coordinator(coordinatorId)?.threadId, kit.store.coordinator(coordinatorId)?.workThreadId], [workThreadId, workThreadId]);
  await settled();
  assert.ok(kit.sent().slice(rang).some(({ threadId }) => threadId === workThreadId), "the manager is woken");
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, workThreadId));
  assert.match(caughtUp, /### The user closed your chat\n\n[^\n]+ Until your next session, these rules replace "How you reach the user" and "How you write to the user"[^\n]*\n\n## How you write to the user\n- Lead with the answer/);
  assert.doesNotMatch(kit.configurationFor(workThreadId, {}).instructions ?? "", /## How you reach the user/, "its next session gets its thread's rules");
  assert.match(textOf(await kit.call("crew_reply", { summary: "Hi" }, workThreadId)), /you have no chat/);
  assert.ok(kit.invalidated().includes("coordinators"));

  const updates = kit.threadUpdates.made.length;
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: false }), { threadId: workThreadId });
  await kit.tick();
  assert.equal(kit.threadUpdates.made.length, updates, "nothing more moved");
  assert.doesNotMatch(textOf(await kit.call("crew_catch_up", {}, workThreadId)), /closed your chat/, "told once");
});

test("off then on gives a new chat; a message typed in the old one is answered with one line saying it's closed, and never reaches the work thread", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId, coordinatorId } = await paired();
  await kit.rpc.setChat({ coordinatorId, on: false });
  await kit.idle(workThreadId, null);

  const { threadId: next } = await kit.rpc.setChat({ coordinatorId, on: true });
  assert.notEqual(next, chatThreadId);
  assert.deepEqual([kit.store.coordinator(coordinatorId)?.threadId, kit.thread(agentThreadId).parentThreadId, kit.thread(workThreadId).visibility], [next, next, "hidden"]);
  await assert.rejects(kit.desks.send(chatThreadId, [{ type: "text", text: "Still there?", mentions: [] }]), /archived/, "bb refuses a message to the archived chat");

  await kit.sidebar.unarchive(chatThreadId);
  const sent = kit.sent().length;
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Still there?", mentions: [] }]);
  await settled();

  assert.deepEqual(
    kit.desks.turns(chatThreadId).slice(-1).map(({ messages }) => messages.map(({ text }) => text)),
    [[CLOSED]],
  );
  assert.equal(kit.sent().length, sent, "nothing forwarded");
  await kit.tick();
  assert.equal(kit.thread(chatThreadId).archivedAt, null, "the old chat stays where the user put it");
});

test("a converge that fails halfway, once the chat opened, still answers with the chat, and the next tick finishes it, repeating no step bb shows done", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const { agentThreadId: first } = await startedAgent(kit, workThreadId);
  const { agentThreadId: second } = await startedAgent(kit, workThreadId, { title: "Second" });
  // why the second update: the first hides the work thread, and the second, the first agent's move, fails.
  kit.threadUpdates.failNext.push(null, bbHttpError(503, "host_unavailable", "bb is restarting"));

  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, chatThreadId, "the switch answers with the chat, which spawned before the failure: the user opens it");
  assert.notEqual(chatThreadId, workThreadId);
  assert.deepEqual(kit.threadUpdates.made, [{ threadId: workThreadId, visibility: "hidden" }]);

  await kit.tick();
  assert.deepEqual(kit.threadUpdates.made.slice(1), [
    { threadId: first, parentThreadId: chatThreadId },
    { threadId: second, parentThreadId: chatThreadId },
  ], "the hide isn't repeated");
  assert.equal(kit.spawned(), 4, "no second chat: the manager, its two agents and one chat");

  await kit.tick();
  assert.equal(kit.threadUpdates.made.length, 3, "a converged pair takes no step");
});

test("switching the chat off moves an archived agent under the work thread too, still archived, so deleting the closed chat leaves it", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId, coordinatorId } = await paired();
  await kit.sidebar.archive(agentThreadId);
  await settled();

  await kit.rpc.setChat({ coordinatorId, on: false });
  assert.deepEqual(states(kit, agentThreadId)[0], { visibility: "visible", parentThreadId: workThreadId, archived: true, deleted: false });

  await kit.sidebar.delete(chatThreadId);
  await settled();
  assert.deepEqual(states(kit, agentThreadId, workThreadId).map(({ deleted }) => deleted), [false, false]);
});

test("bb's notice steered into a chat turn reading the user's message leaves that turn open until the work turn ends, with its reply", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId } = await paired();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();

  await kit.desks.notice(chatThreadId, `@thread:${agentThreadId} is now a child of this thread.`);
  await settled();
  assert.equal(kit.desks.turns(chatThreadId).at(-1)?.end, null, "still Working");

  assert.match(textOf(await kit.call("crew_reply", { summary: "All green." }, workThreadId)), /^Posted in the user's chat\./);
  await kit.idle(workThreadId, null);
  await settled();
  const last = kit.desks.turns(chatThreadId).at(-1);
  assert.deepEqual([last?.user, last?.messages.map(({ text }) => text), last?.end], [["Status?"], ["All green."], { status: "completed", error: null }]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("deleting the work thread, as from its split, deletes the chat too and removes the manager; a chat delete bb refuses keeps the manager until the next tick", async () => {
  const { kit, workThreadId, chatThreadId, coordinatorId } = await paired();
  kit.threadDeletes.failure = bbHttpError(503, "host_unavailable", "bb is restarting");

  await kit.sidebar.delete(workThreadId);
  await settled();
  await kit.tick();
  assert.deepEqual([kit.thread(chatThreadId).deletedAt, kit.store.coordinator(coordinatorId)?.threadId], [null, chatThreadId], "the manager stays while its chat does");

  kit.threadDeletes.failure = null;
  await kit.tick();
  assert.notEqual(kit.thread(chatThreadId).deletedAt, null);
  assert.equal(kit.store.coordinator(coordinatorId), null);
});

test("with the chat gone, the work thread is read again before its delete: a failed read deletes nothing, and one bb no longer has isn't deleted again", async () => {
  const { kit, workThreadId, chatThreadId, coordinatorId } = await paired();
  kit.thread(chatThreadId).deletedAt = 5_000;
  kit.threadReads.byThread.set(workThreadId, bbHttpError(503, "host_unavailable", "bb is restarting"));

  await kit.tick();
  assert.deepEqual([kit.threadDeletes.asked, kit.thread(workThreadId).deletedAt], [[], null]);

  // why the list still shows it live: bb's get can answer it's gone before its list does, and only the final read sees it.
  kit.threadReads.byThread.set(workThreadId, bbHttpError(404, "thread_not_found", "Thread not found"));
  await kit.tick();
  assert.equal(kit.thread(workThreadId).deletedAt, null, "the list shows it live");
  assert.deepEqual(kit.threadDeletes.asked, [], "bb answered it's gone, so no delete is asked");
  assert.notEqual(kit.store.coordinator(coordinatorId), null);
});

test("turning the chat off while the manager is archived is refused before anything changes, and goes through once the manager is unarchived", async () => {
  const { kit, workThreadId, agentThreadId, chatThreadId, coordinatorId } = await paired();
  await kit.sidebar.archive(chatThreadId);
  await settled();

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), { code: "conflict", message: "This manager is archived. Unarchive it in bb first, then turn its chat off." });
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, chatThreadId, "its chat is still its chat");
  assert.doesNotMatch(textOf(await kit.call("crew_catch_up", {}, workThreadId)), /closed your chat/);

  await kit.sidebar.unarchive(chatThreadId);
  await settled();
  await kit.sidebar.unarchive(agentThreadId);
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: false }), { threadId: workThreadId });
  assert.equal(kit.thread(agentThreadId).parentThreadId, workThreadId);
});

test("a switch on whose chat can't spawn is refused and leaves the manager as it was, so a tick after bb recovers spawns no chat", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const spawned = kit.spawned();
  kit.spawns.answer = "refused";

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: true }), /Invalid environment/);
  assert.equal(kit.store.chatOf(coordinatorId), null, "no chat ticket left");

  kit.spawns.answer = "thread";
  await kit.tick();
  assert.equal(kit.spawned(), spawned, "no chat spawned behind the user's back");
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, workThreadId);
  assert.equal(kit.thread(workThreadId).visibility, "visible");
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: true }), { threadId: kit.store.coordinator(coordinatorId)?.threadId }, "and a second try opens the chat");
  assert.notEqual(kit.store.coordinator(coordinatorId)?.threadId, workThreadId);
});

test("turning the chat off while a message waits to send in it is refused, and changes nothing; once none waits, it turns off", async () => {
  const { kit, workThreadId, coordinatorId, chatThreadId } = await paired();
  kit.userQueues(chatThreadId, "Remind me about the backoff question.");

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), {
    code: "conflict",
    message: "A message in this chat is still waiting to send, queued or scheduled, and would reach nobody once the chat closes. Send it now or delete it, then turn the chat off.",
  });
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, chatThreadId);
  assert.deepEqual(states(kit, workThreadId, chatThreadId), [
    { visibility: "hidden", parentThreadId: null, archived: false, deleted: false },
    { visibility: "visible", parentThreadId: null, archived: false, deleted: false },
  ]);

  const [queued] = kit.queued(chatThreadId);
  await kit.userDeletes(queued ?? assert.fail("nothing queued"));
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: false }), { threadId: workThreadId });
});

test("a rename of the chat in bb's sidebar names the manager's own thread once the chat is off", async () => {
  const { kit, workThreadId, coordinatorId, chatThreadId } = await paired();
  kit.sidebar.rename(chatThreadId, "Webhooks QA");

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.equal(kit.thread(workThreadId).title, "Webhooks QA");
});

// ---- a manager started in a chat ------------------------------------------------------------------

const GOAL = "Migrate the webhook service";

/** The panel starts a manager from its page on Claude Code, which opens it in a chat; its chat, and the work thread behind it. */
async function startedInChat(kit = harness()) {
  const { coordinatorId, threadId: chatThreadId } = await kit.startManager("Webhooks", { goal: GOAL, verify: false, inChat: true });
  await settled();
  const { workThreadId } = kit.store.coordinator(coordinatorId) ?? assert.fail("not started");
  return { kit, coordinatorId, chatThreadId, workThreadId };
}

/** The chat's turns as bb shows them, each message as written. */
const shown = (kit: ReturnType<typeof harness>, chatThreadId: string) => kit.desks.turns(chatThreadId).map(({ by, user, messages, end }) => ({ by, user, messages: messages.map(({ text }) => text), end }));
const COMPLETED = { status: "completed", error: null } as const;

test("AC1: a manager started in a chat answers its goal there: the goal, Working while the work turn that read it runs, then its one reply; the turn closes as that work turn ends", async () => {
  const { kit, chatThreadId, workThreadId } = await startedInChat();
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: [], end: null }], "Working");

  assert.match(textOf(await kit.call("crew_reply", { summary: "I'll map the cron jobs first, then plan the move." }, workThreadId)), /^Posted in the user's chat\./);
  await kit.idle(workThreadId, "Replied in the chat.");
  await settled();

  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: ["I'll map the cron jobs first, then plan the move."], end: COMPLETED }]);
  assert.deepEqual(kit.sent().filter(({ threadId }) => threadId === workThreadId), [], "the goal reached the work thread once, at its spawn");
  assert.deepEqual(kit.desks.problems(), []);
});

test("AC3, AC5: a chat spawn bb refuses after the work thread exists: the first crew_reply waits, reported as nothing, until the next tick spawns the chat with the goal; then it is posted in the goal's turn, and a start sent again answers with that chat", async () => {
  const kit = harness();
  kit.deskSpawns.refused = true;
  const coordinatorId = await kit.createManager("Webhooks");
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) }), /Unknown provider: rm-chat-claude-code/);
  const { threadId, workThreadId } = kit.store.coordinator(coordinatorId) ?? assert.fail("not started");
  assert.deepEqual([threadId, kit.thread(workThreadId).visibility, kit.store.chat(coordinatorId)], [workThreadId, "hidden", null], "the work thread runs, hidden, with no chat bound");

  let said: string | null = null;
  const reply = kit.call("crew_reply", { summary: "I'll map the cron jobs first." }, workThreadId).then((result) => (said = textOf(result)));
  await kit.tick();
  assert.equal(said, null, "a tick that can't spawn the chat leaves the reply waiting: not lost, not reported as posted");

  kit.deskSpawns.refused = false;
  await kit.tick();
  await reply;
  const chatThreadId = kit.store.chat(coordinatorId)?.threadId ?? assert.fail("no chat");
  assert.match(said ?? "", /^Posted in the user's chat\./);
  assert.deepEqual(kit.thread(chatThreadId).spawnedWith.input, [{ type: "text", text: GOAL, mentions: [] }], "the chat opens with the goal, as the start would have");
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: ["I'll map the cron jobs first."], end: null }]);

  assert.deepEqual(await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest("Again") }), { threadId: chatThreadId });
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: ["I'll map the cron jobs first."], end: COMPLETED }]);
  assert.deepEqual([kit.store.chatThreadsOf(coordinatorId), kit.sent().filter((sent) => sent.threadId === workThreadId)], [[chatThreadId], []], "one chat, and the goal sent nowhere again");
  assert.deepEqual(kit.store.unannounced(coordinatorId), [], "no chat-switched update");
  assert.deepEqual(kit.desks.problems(), []);
});

test("AC5: a start sent again before any tick spawns the missing chat itself, and answers with it", async () => {
  const kit = harness();
  kit.deskSpawns.refused = true;
  const coordinatorId = await kit.createManager("Webhooks");
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) }));
  kit.deskSpawns.refused = false;

  const { threadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });

  assert.deepEqual([threadId, kit.thread(threadId).providerId, kit.store.chatThreadsOf(coordinatorId)], [kit.store.chat(coordinatorId)?.threadId, "rm-chat-claude-code", [threadId]]);
  assert.deepEqual(kit.desks.turns(threadId).flatMap(({ user }) => user), [GOAL]);
});

test("a work turn that read the goal and ended before its chat opened is answered at once as the chat opens: its last words, and the turn closed", async () => {
  const kit = harness();
  kit.deskSpawns.refused = true;
  const coordinatorId = await kit.createManager("Webhooks");
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) }));
  const { workThreadId } = kit.store.coordinator(coordinatorId) ?? assert.fail("not started");
  await kit.idle(workThreadId, "Ready. I'll map the cron jobs first.");

  kit.deskSpawns.refused = false;
  await kit.tick();
  await settled();

  const chatThreadId = kit.store.chat(coordinatorId)?.threadId ?? assert.fail("no chat");
  const [turn] = shown(kit, chatThreadId);
  assert.deepEqual([turn?.user, turn?.end, turn?.messages], [[GOAL], COMPLETED, ["Ready. I'll map the cron jobs first."]]);
  assert.deepEqual(kit.desks.problems(), []);
});
