import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { memoryFileSchema } from "../../../model/memory-file.ts";
import { harness } from "../../testing/harness.ts";
import { bbHttpError, newThreadRequest, settled, textOf } from "../../testing/helpers.ts";
import { asShown } from "../../testing/fake-bb/desk.ts";

// A manager started in a chat: its goal is the chat's first message, which starts its work thread
// as the chat passes it on, at once or when scheduled, against a fake bb as strict as bb 0.52.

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
