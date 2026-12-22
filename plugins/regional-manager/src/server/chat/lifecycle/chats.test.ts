import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { memoryFileSchema } from "../../../model/memory-file.ts";
import { createChats } from "./chats.ts";
import { coordinating, startedAgent } from "../../testing/flows.ts";
import { harness } from "../../testing/harness.ts";
import { bbHttpError, newThreadRequest, settled, textOf } from "../../testing/helpers.ts";
import { asShown } from "../../testing/fake-bb/desk.ts";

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

// Checked as the tests compile: a caller implementing the lifecycle's store owes it no manager list but listed(), which reconciliation reads.
type LifecycleStore = Parameters<typeof createChats>[0]["store"];
const owesNoCoordinators: "coordinators" extends keyof LifecycleStore ? never : true = true;
void owesNoCoordinators;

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
    kit.desks.turns(chatThreadId).slice(-1).map(({ messages }) => messages.map(({ text }) => asShown(text))),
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
  assert.deepEqual([last?.user, last?.messages.map(({ text }) => asShown(text)), last?.end], [["Status?"], ["All green."], { status: "completed", error: null }]);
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

/** The chat's turns as bb shows them, each message as written. */
const shown = (kit: ReturnType<typeof harness>, chatThreadId: string) => kit.desks.turns(chatThreadId).map(({ by, user, messages, end }) => ({ by, user, messages: messages.map(({ text }) => asShown(text)), end }));
const COMPLETED = { status: "completed", error: null } as const;
/** The work thread the manager runs in; fails when none has started. */
const workOf = (kit: ReturnType<typeof harness>, coordinatorId: Parameters<ReturnType<typeof harness>["store"]["coordinator"]>[0]) => kit.store.coordinator(coordinatorId)?.workThreadId ?? assert.fail("no work thread started");

/** The panel starts a manager from its page on Claude Code, its goal sent from the chat at once, or scheduled for later (`sendAt`): its chat. */
async function startedInChat({ sendAt }: { sendAt?: number } = {}) {
  const kit = harness();
  const coordinatorId = await kit.createManager("Webhooks");
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(GOAL), ...(sendAt === undefined ? {} : { sendAt }) } });
  await settled();
  /** bb sends the chat's scheduled goal from its queue: as its time comes, or Send now. */
  const sendScheduled = async () => {
    for (const row of kit.queued(chatThreadId)) await kit.dispatch(row);
    await settled();
  };
  return { kit, coordinatorId, chatThreadId, sendScheduled };
}

test("AC1: a manager started in a chat answers its goal there: the goal, Working while the work turn that read it runs, then its one reply; the turn closes as that work turn ends", async () => {
  const { kit, coordinatorId, chatThreadId } = await startedInChat();
  const workThreadId = workOf(kit, coordinatorId);
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: [], end: null }], "Working");

  assert.match(textOf(await kit.call("crew_reply", { summary: "I'll map the cron jobs first, then plan the move." }, workThreadId)), /^Posted in the user's chat\./);
  await kit.idle(workThreadId, "Replied in the chat.");
  await settled();

  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: ["I'll map the cron jobs first, then plan the move."], end: COMPLETED }]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a goal scheduled for later waits in the chat alone: the manager is listed started in its chat, with no work thread, which no tick starts; its switch refuses to close a chat it has nothing to close to", async () => {
  const { kit, coordinatorId, chatThreadId } = await startedInChat({ sendAt: 5_000_000 });
  await kit.tick();

  assert.deepEqual([kit.spawned(), kit.desks.turns(chatThreadId), kit.thread(chatThreadId).spawnedWith.sendAt], [1, [], 5_000_000], "the chat alone, its goal not sent");
  assert.deepEqual(kit.store.listed().map(({ threadId, workThreadId }) => [threadId, workThreadId]), [[chatThreadId, null]]);
  assert.deepEqual([kit.store.notStarted(), kit.store.startOf(coordinatorId)], [[], { kind: "started", threadId: chatThreadId }], "so its page opens the chat, and offers no Delete");
  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), { code: "conflict", message: /its chat stays on until your first message there reaches it/ });
});

test("a scheduled goal deleted from the chat's queue never reaches a work thread", async () => {
  const { kit, coordinatorId, chatThreadId } = await startedInChat({ sendAt: 5_000_000 });
  const [row] = kit.queued(chatThreadId);
  await kit.userDeletes(row ?? assert.fail("the goal isn't queued in the chat"));

  await kit.tick();
  await kit.tick();

  assert.deepEqual([kit.spawned(), kit.store.coordinator(coordinatorId)], [1, null]);
});

test("Send now on a scheduled goal starts the work thread then, with it", async () => {
  const { kit, coordinatorId, chatThreadId, sendScheduled } = await startedInChat({ sendAt: 5_000_000 });

  await sendScheduled();

  const workThreadId = workOf(kit, coordinatorId);
  assert.deepEqual(kit.thread(workThreadId).spawnedWith.input, [{ type: "text", text: GOAL, mentions: [] }]);
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: [], end: null }], "Working");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a message sent before the scheduled goal starts the work thread and reaches it once; the goal, sent later, is passed on to it once", async () => {
  const { kit, coordinatorId, chatThreadId, sendScheduled } = await startedInChat({ sendAt: 5_000_000 });

  await kit.desks.send(chatThreadId, [{ type: "text", text: "Before you start: the cron box is read-only.", mentions: [] }]);
  await settled();
  const workThreadId = workOf(kit, coordinatorId);
  assert.deepEqual(kit.thread(workThreadId).spawnedWith.input, [{ type: "text", text: "Before you start: the cron box is read-only.", mentions: [] }]);

  await sendScheduled();
  assert.deepEqual(kit.sent().filter((sent) => sent.threadId === workThreadId).map(({ input }) => input), [[{ type: "text", text: GOAL, mentions: [] }]], "the goal once, behind the first message");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a work thread bb refuses to spawn as the chat passes on the goal ends the chat's turn failed, saying why; no tick starts it; Continue starts it with the goal, on what the goal was sent on, and the manager answers in that turn", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });
  kit.spawns.answer = "refused";
  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();

  const why = "I couldn't start my work thread to read your message: HTTP 400: Invalid environment. Press Continue to try again, or send it again.";
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: [why], end: { status: "failed", error: why } }]);
  kit.spawns.answer = "thread";
  await kit.tick();
  assert.deepEqual([kit.store.coordinator(coordinatorId), kit.spawned()], [null, 1], "no tick starts it: only the chat exists");
  assert.deepEqual(await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest("Again") }), { threadId: chatThreadId }, "a start sent again answers with the chat");

  // why a pick before Continue: bb retries a failed request on what it ran on, not on what the picker holds now (retryExecution, bb 0.52).
  await kit.desks.pick(chatThreadId, { model: "sonnet", reasoningLevel: "medium" });
  await kit.desks.retry(chatThreadId);
  await settled();
  const workThreadId = workOf(kit, coordinatorId);
  assert.deepEqual([kit.thread(workThreadId).spawnedWith.input, kit.thread(workThreadId).spawnedWith.model, kit.thread(workThreadId).spawnedWith.reasoningLevel], [[{ type: "text", text: GOAL, mentions: [] }], "opus", "high"]);
  assert.match(textOf(await kit.call("crew_reply", { summary: "Ready." }, workThreadId)), /^Posted in the user's chat\./);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(shown(kit, chatThreadId).at(-1)?.messages, ["Ready."]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("after a refused start, the user's next message starts the work thread with its own words, on its own pick", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });
  kit.spawns.answer = "refused";
  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  kit.spawns.answer = "thread";

  await kit.desks.pick(chatThreadId, { model: "sonnet", reasoningLevel: "medium" });
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Start with the cron box.", mentions: [] }]);
  await settled();

  const { input, model, reasoningLevel } = kit.thread(workOf(kit, coordinatorId)).spawnedWith;
  assert.deepEqual([input, model, reasoningLevel], [[{ type: "text", text: "Start with the cron box.", mentions: [] }], "sonnet", "medium"]);
  assert.deepEqual(shown(kit, chatThreadId).at(-1), { by: "user", user: ["Start with the cron box."], messages: [], end: null }, "Working");
  assert.deepEqual(kit.desks.problems(), []);
});

/** A manager on Claude Code whose chat passed its goal on to a work thread bb refused to spawn: the chat's turn failed. */
async function refusedStart() {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });
  kit.spawns.answer = "refused";
  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  kit.spawns.answer = "thread";
  return { kit, coordinatorId, chatThreadId };
}

test("a work thread whose spawn answer bb lost, but whose thread.created bound it, reads the goal: the chat's turn goes on, Working, and the goal reaches it once", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });
  kit.spawns.answer = "lost";
  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  kit.spawns.answer = "thread";

  const workThreadId = workOf(kit, coordinatorId);
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: [], end: null }], "Working, with no word of a failure");
  assert.match(textOf(await kit.call("crew_reply", { summary: "On it." }, workThreadId)), /^Posted in the user's chat\./);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: ["On it."], end: COMPLETED }]);
  assert.deepEqual([kit.spawned(), kit.sent().filter((sent) => sent.threadId === workThreadId)], [2, []], "the goal, once: as the work thread's first message");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a work thread whose spawn answer and thread.created bb both lost: the chat says it couldn't confirm the start, never to send again, and Continue finds the thread bb made", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });
  kit.spawns.answer = "lost";
  kit.spawns.created = false;
  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  kit.spawns.answer = "thread";
  kit.spawns.created = true;

  const why = "I couldn't confirm that my work thread started to read your message: socket hang up. Press Continue to check, and start it if it didn't.";
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "user", user: [GOAL], messages: [why], end: { status: "failed", error: why } }]);
  await kit.desks.retry(chatThreadId);
  await settled();

  assert.deepEqual([workOf(kit, coordinatorId), kit.spawned()], ["thr_2", 2], "the thread bb made, bound; none spawned again");
  assert.deepEqual(kit.sent().filter((sent) => sent.threadId === "thr_2"), [], "the goal, once: as its first message");
  assert.deepEqual(kit.desks.problems(), []);
});

const GOAL_FILE = memoryFileSchema.parse("GOAL.md");

for (const how of ["Continue", "the user's next message"] as const) {
  test(`a GOAL.md edit saved on the Board after a refused start survives ${how}, which then starts the work thread`, async () => {
    const { kit, coordinatorId, chatThreadId } = await refusedStart();
    const { text } = await kit.rpc.memoryRead({ coordinatorId, file: GOAL_FILE });
    assert.equal(text?.content, GOAL, "the refused start wrote the goal");
    const edited = `${GOAL}\n\nKeep the release on hold.\n`;
    assert.equal((await kit.rpc.memoryWrite({ coordinatorId, file: GOAL_FILE, content: edited, baseVersion: text?.version ?? null })).outcome, "saved");

    if (how === "Continue") await kit.desks.retry(chatThreadId);
    else await kit.desks.send(chatThreadId, [{ type: "text", text: "Start with the cron box.", mentions: [] }]);
    await settled();

    assert.equal(kit.thread(workOf(kit, coordinatorId)).status, "active", "the work thread started");
    assert.equal((await kit.rpc.memoryRead({ coordinatorId, file: GOAL_FILE })).text?.content, edited);
    assert.deepEqual(kit.desks.problems(), []);
  });
}

test("a goal that mentions a plugin item makes GOAL.md the goal as typed, without the context bb resolved for the mention, which still reaches the work thread", async () => {
  const kit = harness();
  const coordinatorId = await kit.createManager("Webhooks");
  const typed = "Review @Ticket before the move";
  const mention = { start: 7, end: 14, resource: { kind: "plugin" as const, label: "Ticket", itemId: "tkt_1", pluginId: "tickets" } };
  await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(typed), input: [{ type: "text", text: typed, mentions: [mention] }] } });
  await settled();

  const sent = kit.thread(workOf(kit, coordinatorId)).spawnedWith.input ?? [];
  assert.ok(sent.some((part) => part.type === "text" && part.visibility === "agent-only" && part.text.startsWith("Context for @Ticket")), "the work thread reads the resolved context");
  assert.equal(readFileSync(join(kit.memory.of(coordinatorId).dir, "GOAL.md"), "utf8"), typed);
});

test("Continue after a refused start passes the goal on whole, its mention and image included, and GOAL.md is still its visible text", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  const typed = "Review @Ticket before the move";
  const goal = [
    { type: "text" as const, text: typed, mentions: [{ start: 7, end: 14, resource: { kind: "plugin" as const, label: "Ticket", itemId: "tkt_1", pluginId: "tickets" } }] },
    { type: "image" as const, url: "https://example.com/cron.png" },
  ];
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(typed), input: goal } });
  kit.spawns.answer = "refused";
  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  kit.spawns.answer = "thread";

  await kit.desks.retry(chatThreadId);
  await settled();

  const [text, image, context] = kit.thread(workOf(kit, coordinatorId)).spawnedWith.input ?? [];
  assert.deepEqual([text, image, context?.type === "text" && context.visibility], [...goal, "agent-only"], "the goal whole, then bb's context for its mention");
  assert.equal(readFileSync(join(kit.memory.of(coordinatorId).dir, "GOAL.md"), "utf8"), typed);
});

test("bb's notice that a thread moved under a chat whose goal is scheduled starts nothing; the goal, as it fires, starts the work thread, and is its first message and its GOAL.md", async () => {
  const { kit, coordinatorId, chatThreadId, sendScheduled } = await startedInChat({ sendAt: 5_000_000 });

  await kit.desks.notice(chatThreadId, "@thread:thr_other is now a child of this thread.");
  await settled();
  assert.deepEqual([kit.spawned(), kit.store.coordinator(coordinatorId)], [1, null], "no work thread");
  assert.deepEqual(shown(kit, chatThreadId), [{ by: "desk", user: [], messages: [], end: COMPLETED }], "accepted and closed");

  await sendScheduled();
  const workThreadId = workOf(kit, coordinatorId);
  assert.deepEqual(kit.thread(workThreadId).spawnedWith.input, [{ type: "text", text: GOAL, mentions: [] }]);
  assert.equal(readFileSync(join(kit.memory.of(coordinatorId).dir, "GOAL.md"), "utf8"), GOAL);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a manager whose chat waits for its scheduled goal is a manager: its Board, its settings and its memory read", async () => {
  const { kit, coordinatorId } = await startedInChat({ sendAt: 5_000_000 });

  const board = await kit.rpc.board({ coordinatorId });
  assert.deepEqual([board.issues, (await kit.rpc.memoryList({ coordinatorId })).files], [[], []]);
  assert.deepEqual(await kit.rpc.settings({ coordinatorId }), { compactAt: null, modelContextWindow: null, showEmptyStatuses: false });
});

for (const how of ["bb's delete event", "the tick, its event missed"] as const) {
  test(`deleting the chat of a manager whose goal is scheduled removes the manager, by ${how}: it is no longer listed, and its start is refused as unknown`, async () => {
    const { kit, coordinatorId, chatThreadId } = await startedInChat({ sendAt: 5_000_000 });

    if (how === "bb's delete event") await kit.sidebar.delete(chatThreadId);
    else {
      kit.thread(chatThreadId).deletedAt = 5_000;
      await kit.tick();
    }
    await settled();

    assert.deepEqual([kit.store.listed(), kit.store.notStarted(), kit.store.startOf(coordinatorId)], [[], [], null]);
    await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) }), { code: "not_found" });
  });
}

test("a chat deleted as it passes its goal on never leaves a work thread running: the manager goes, with every thread it had", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });
  // why a hook on the read: the tick's removal reads the chat while the chat passes its goal on, and the user deletes it meanwhile.
  kit.threadReads.read = async (threadId) => {
    if (threadId !== chatThreadId) return;
    kit.threadReads.read = null;
    await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
    await settled();
    kit.thread(chatThreadId).deletedAt = 5_000;
  };

  await kit.tick();
  await settled();
  await kit.tick();
  await settled();

  const spawned = Array.from({ length: kit.spawned() }, (_, at) => `thr_${at + 1}`);
  assert.deepEqual(spawned.filter((threadId) => kit.thread(threadId).deletedAt === null), [], "no thread of the manager's is left");
  assert.deepEqual([kit.store.listed(), kit.store.startOf(coordinatorId)], [[], null]);
});

test("a chat deleted after a refused start is forgotten by the relay at the next tick, its session included", async () => {
  const { kit, chatThreadId } = await refusedStart();
  // why a spy on Set: the relay's sessions show nowhere but its memory, which a deleted chat must not keep.
  const holding = new Set<Set<unknown>>();
  const add = Set.prototype.add;
  Set.prototype.add = function (this: Set<unknown>, value: unknown) {
    // why only the relay's own adds: a set the tick builds to walk them (new Set) calls add too, and goes with the tick.
    if (value === chatThreadId && /chat\/relay\/state\.ts/.test(new Error().stack?.split("\n")[2] ?? "")) add.call(holding, this);
    return add.call(this, value);
  };
  try {
    kit.spawns.answer = "refused";
    await kit.desks.send(chatThreadId, [{ type: "text", text: "Still there?", mentions: [] }]);
    await settled();
    assert.ok([...holding].some((held) => held.has(chatThreadId)), "the relay holds the chat's session");

    await kit.sidebar.delete(chatThreadId);
    await settled();
    await kit.tick();

    assert.deepEqual([...holding].filter((held) => held.has(chatThreadId)), []);
  } finally {
    Set.prototype.add = add;
  }
});

test("a start whose chat answer bb lost, sent again on Codex, opens its chat on Codex's desk: the ticket left for the lost chat on Claude Code's desk is replaced, and that chat deleted", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  kit.spawns.answer = "lost";
  kit.spawns.created = false;
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) }), /socket hang up/);
  kit.spawns.answer = "thread";
  kit.spawns.created = true;
  const onCodex = { ...newThreadRequest(GOAL), providerId: "codex", model: "gpt-default" };
  kit.threadDeletes.failure = bbHttpError(503, "host_unavailable", "bb is restarting");
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: onCodex }), /bb is restarting/);
  assert.deepEqual([kit.spawned(), kit.store.chatOf(coordinatorId)?.deskId], [1, "rm-chat-claude-code"], "a delete bb refused changes nothing");
  kit.threadDeletes.failure = null;

  const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request: onCodex });
  const [lost, ...released] = kit.desks.firstTurns.held.splice(0);
  await assert.rejects(async () => lost?.(), /Thread not found/, "the lost chat is gone, so its goal reaches nobody");
  await Promise.all(released.map((release) => release()));
  await settled();

  assert.deepEqual([kit.thread(chatThreadId).providerId, kit.store.chat(coordinatorId)?.deskId, kit.thread(workOf(kit, coordinatorId)).providerId], ["rm-chat-codex", "rm-chat-codex", "codex"]);
  assert.deepEqual([chatThreadId === "thr_1", kit.thread("thr_1").deletedAt !== null], [false, true], "the lost chat on Claude Code's desk, deleted");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a start whose chat answer bb lost, sent again on a provider with no desk, deletes that chat and starts in one thread", async () => {
  const kit = harness();
  kit.desks.firstTurns.holding = true;
  const coordinatorId = await kit.createManager("Webhooks");
  kit.spawns.answer = "lost";
  kit.spawns.created = false;
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) }), /socket hang up/);
  kit.desks.firstTurns.held.splice(0);
  kit.spawns.answer = "thread";
  kit.spawns.created = true;

  const { threadId } = await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(GOAL), providerId: "pi", model: "pi-model" } });

  assert.deepEqual([threadId, kit.store.coordinator(coordinatorId)?.threadId, kit.store.chatOf(coordinatorId), kit.thread("thr_1").deletedAt !== null], ["thr_2", "thr_2", null, true]);
});

test("a profile edit while the chat waits for its goal renames the chat, and the work thread starts with the new name", async () => {
  const { kit, coordinatorId, chatThreadId, sendScheduled } = await startedInChat({ sendAt: 5_000_000 });

  await kit.rpc.setProfile({ coordinatorId, profile: { name: "Cron mover", description: null, avatar: { kind: "blob", shape: "circle", hue: "purple", expression: "neutral" } } });
  await sendScheduled();

  assert.deepEqual([kit.thread(chatThreadId).title, kit.thread(workOf(kit, coordinatorId)).title], ["Cron mover", "Cron mover"]);
});
