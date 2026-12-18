import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import plugin from "../../../server.ts";
import { COORDINATORS_TAG, coordinatorContract as contract } from "../../contract.ts";
import type { Avatar } from "../../model/profile/avatar.ts";
import type { Profile } from "../../model/profile/profile.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";
import { memoryStorage } from "../memory-storage.ts";
import { heldAs030 } from "../store/test-store.ts";
import { harness, newThreadRequest, settled } from "../test-harness.ts";
import { PLACEHOLDER } from "./held-managers.ts";

// A regional manager's record through the RPC the panel calls, as server.ts registers it: created
// with its profile and no thread, started by the goal sent from its page, edited before and after,
// and deleted while it has no thread.

const PROFILE: Profile = { name: "Webhooks", description: "Moves the webhook service off the cron box.", avatar: { kind: "blob", shape: "cloud", hue: "amber", expression: "neutral" } };
const GOAL = "Migrate the webhook service";

const goalFile = (kit: ReturnType<typeof harness>, id: CoordinatorId) => join(kit.memory.of(id).dir, "GOAL.md");

/** A regional manager created through the RPC with PROFILE, as server.ts wires it. */
async function created() {
  const kit = harness();
  const coordinatorId = coordinatorIdSchema.parse((await kit.rpc.createCoordinator({ profile: PROFILE })).coordinatorId);
  const listed = async () => ({ coordinators: kit.store.coordinators(), notStarted: kit.store.notStarted() });
  const start = async (goal = GOAL) => (await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(goal) })).threadId;
  const setProfile = async (profile: Profile, id = coordinatorId) => kit.rpc.setProfile({ coordinatorId: id, profile });
  return { kit, coordinatorId, listed, start, setProfile };
}

test("server.ts registers the record's RPC: Create spawns nothing, and the goal starts the regional manager in a chat titled with its name", async () => {
  const kit = harness();
  const loaded = kit.load(plugin);
  const { coordinatorId } = contract.createCoordinator.output.parse(await loaded.callRpc("createCoordinator", { profile: PROFILE }));
  assert.equal(kit.spawned(), 0);
  assert.deepEqual(contract.coordinators.output.parse(await loaded.callRpc("coordinators", {})), { coordinators: [], notStarted: [{ id: coordinatorId, ...PROFILE }] });

  const { threadId } = contract.startCoordinator.output.parse(await loaded.callRpc("startCoordinator", { coordinatorId, request: newThreadRequest(GOAL) }));
  assert.deepEqual([kit.thread(threadId).title, kit.thread(threadId).providerId], ["Webhooks", "rm-chat-claude-code"]);
  assert.deepEqual(loaded.experimental_rpcInvalidations.filter((tags) => tags?.includes(COORDINATORS_TAG)).length, 2, "the create and the chat's bind refresh the list");
});

for (const { providerId, model, deskId } of [
  { providerId: "claude-code", model: "opus", deskId: "rm-chat-claude-code" },
  { providerId: "codex", model: "gpt-default", deskId: "rm-chat-codex" },
]) {
  test(`AC1-2: its goal on ${providerId} starts it in a chat, the goal the user's first message there, Working; the chat passes it on by spawning the work thread with it, hidden, once, with its GOAL.md`, async () => {
    const { kit, coordinatorId, listed } = await created();
    const request = { ...newThreadRequest(GOAL), providerId, model };

    const { threadId: chatThreadId } = await kit.rpc.startCoordinator({ coordinatorId, request });
    await settled();

    const { workThreadId } = kit.store.coordinator(coordinatorId) ?? assert.fail("no work thread started");
    const [work, chat] = [kit.thread(workThreadId), kit.thread(chatThreadId)];
    assert.deepEqual([chat.title, chat.visibility, chat.providerId, chat.environmentId, chat.spawnedWith.input], ["Webhooks", "visible", deskId, null, request.input]);
    assert.deepEqual([work.title, work.visibility, work.providerId, work.spawnedWith.input, work.spawnedWith.environment], ["Webhooks", "hidden", providerId, [{ type: "text", text: GOAL, mentions: [] }], request.environment]);
    assert.deepEqual(kit.desks.picked(chatThreadId), { model, reasoningLevel: "high" }, "its picker starts on what the composer picked");
    assert.deepEqual(kit.desks.turns(chatThreadId), [{ by: "user", user: [GOAL], messages: [], end: null }], "the goal, and Working");
    assert.deepEqual(kit.sent().filter((sent) => sent.threadId === workThreadId), [], "the goal reached the work thread once, as its first message");
    assert.equal(readFileSync(goalFile(kit, coordinatorId), "utf8"), GOAL);
    const { coordinators } = await listed();
    assert.deepEqual(coordinators.map((c) => [c.threadId, c.workThreadId]), [[chatThreadId, workThreadId]]);
    assert.deepEqual(kit.desks.problems(), []);
  });
}

test("AC2: a manager started in a chat has the chat's rules from its first session, and no update that it was given one", async () => {
  const { kit, coordinatorId, start } = await created();
  await start();
  await settled();
  const { workThreadId } = kit.store.coordinator(coordinatorId) ?? assert.fail("no work thread started");

  assert.match(kit.configurationFor(workThreadId, {}).instructions ?? "", /## How you reach the user/);
  assert.deepEqual(kit.store.unannounced(coordinatorId), [], "no chat-switched update");
});

test("AC6: its goal on a provider with no desk starts it as before: one visible thread, the thread's own rules, no chat", async () => {
  const { kit, coordinatorId } = await created();

  const { threadId } = await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(GOAL), providerId: "pi", model: "pi-model" } });

  assert.deepEqual([kit.spawned(), kit.thread(threadId).visibility, kit.thread(threadId).providerId], [1, "visible", "pi"]);
  assert.deepEqual([kit.store.coordinator(coordinatorId)?.threadId, kit.store.coordinator(coordinatorId)?.workThreadId, kit.store.chatOf(coordinatorId)], [threadId, threadId, null]);
  assert.doesNotMatch(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/);
});

test("a goal scheduled for later on a provider with no desk leaves its one thread idle, the goal waiting in its queue, until bb sends it", async () => {
  const { kit, coordinatorId } = await created();

  const { threadId } = await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(GOAL), providerId: "pi", model: "pi-model", sendAt: 5_000_000 } });
  await settled();
  const [row] = kit.queued(threadId);
  assert.deepEqual([kit.thread(threadId).status, kit.thread(threadId).spawnedWith.sendAt, kit.queued(threadId).length], ["idle", 5_000_000, 1], "idle, the goal scheduled");
  assert.equal(readFileSync(goalFile(kit, coordinatorId), "utf8"), GOAL);

  await kit.dispatch(row ?? assert.fail("no row"));
  assert.deepEqual([kit.thread(threadId).status, kit.queued(threadId)], ["active", []], "the goal sent, its turn running");
});

for (const then of [{ providerId: "codex", model: "gpt-default" }, { providerId: "pi", model: "pi-model" }]) {
  test(`a start on a provider with no desk that bb refuses leaves no GOAL.md: its goal changed and sent again on ${then.providerId} becomes GOAL.md`, async () => {
    const { kit, coordinatorId } = await created();
    kit.spawns.answer = "refused";
    await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest("Goal A"), providerId: "pi", model: "pi-model" } }), /Invalid environment/);
    kit.spawns.answer = "thread";

    await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest("Goal B"), ...then } });
    await settled();

    assert.equal(readFileSync(goalFile(kit, coordinatorId), "utf8"), "Goal B");
  });
}

test("a start on a provider with no desk whose answer bb lost keeps its GOAL.md for the start sent again, which finds the thread bb made", async () => {
  const { kit, coordinatorId } = await created();
  kit.spawns.answer = "lost";
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest("Goal A"), providerId: "pi", model: "pi-model" } }), /socket hang up/);
  kit.spawns.answer = "thread";

  await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest("Goal B"), providerId: "pi", model: "pi-model" } });

  assert.deepEqual([kit.spawned(), readFileSync(goalFile(kit, coordinatorId), "utf8")], [1, "Goal A"], "the thread bb made reads Goal A");
});

test("AC4: a goal sent twice at once, or again once started, starts one manager with one chat and one work thread, and every send answers with its chat", async () => {
  const { kit, coordinatorId, start } = await created();

  const [first, second] = await Promise.all([start(), start()]);
  const again = await start("Something else");
  await settled();

  assert.equal(kit.spawned(), 2);
  assert.deepEqual([second, again], [first, first]);
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, first);
  assert.deepEqual(kit.desks.turns(first).flatMap(({ user }) => user), [GOAL], "the chat shows the goal once");
});

test("a chat bb refuses refuses the start and leaves no ticket: the regional manager is not started, its page keeps its goal, and the goal sent again starts it", async () => {
  const { kit, coordinatorId, start, listed } = await created();
  kit.spawns.answer = "refused";
  await assert.rejects(start("First try"), /Invalid environment/);
  assert.deepEqual([kit.store.startOf(coordinatorId)?.kind, kit.store.chatOf(coordinatorId), (await listed()).notStarted.map(({ id }) => id)], ["not-started", null, [coordinatorId]]);

  kit.spawns.answer = "thread";
  const threadId = await start("Second try");
  await settled();

  assert.deepEqual([kit.spawned(), kit.store.coordinator(coordinatorId)?.threadId], [2, threadId]);
  assert.equal(readFileSync(goalFile(kit, coordinatorId), "utf8"), "Second try");
  assert.deepEqual(kit.desks.turns(threadId).flatMap(({ user }) => user), ["Second try"]);
});

test("a chat bb made whose answer and thread.created were both lost is answered by its goal sent again with that chat: none spawned again, and its work thread starts once", async () => {
  const { kit, coordinatorId, start } = await created();
  kit.desks.firstTurns.holding = true;
  kit.spawns.answer = "lost";
  kit.spawns.created = false;
  await assert.rejects(start("First try"), /socket hang up/);
  assert.equal(kit.store.roleOfThread("thr_1"), null, "nothing bound the chat");

  kit.spawns.answer = "thread";
  kit.spawns.created = true;
  const threadId = await start("Second try");
  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();

  assert.deepEqual([threadId, kit.store.chatThreadsOf(coordinatorId), kit.store.coordinator(coordinatorId)?.workThreadId, kit.spawned()], ["thr_1", ["thr_1"], "thr_2", 2]);
  assert.equal(readFileSync(goalFile(kit, coordinatorId), "utf8"), "First try", "the chat's own first message");
});

test("a start the composer's contract doesn't allow is refused before it runs: no project, no memory, no thread", async () => {
  const kit = harness();
  const loaded = kit.load(plugin);
  const { coordinatorId } = contract.createCoordinator.output.parse(await loaded.callRpc("createCoordinator", { profile: PROFILE }));
  const { environment: _, ...placeless } = newThreadRequest(GOAL);

  for (const request of [placeless, { ...newThreadRequest(GOAL), input: [] }, { ...newThreadRequest(GOAL), providerId: 7 }]) {
    await assert.rejects(loaded.callRpc("startCoordinator", { coordinatorId, request }), { code: "invalid_input" }, JSON.stringify(request));
  }

  assert.equal(kit.spawned(), 0);
  assert.deepEqual(contract.coordinators.output.parse(await loaded.callRpc("coordinators", {})).notStarted.map(({ id }) => id), [coordinatorId]);
});

test("a start passes on only the composer's fields: one bb would take from another caller, such as visibility, never reaches the spawn", async () => {
  const kit = harness();
  const loaded = kit.load(plugin);
  const { coordinatorId } = contract.createCoordinator.output.parse(await loaded.callRpc("createCoordinator", { profile: PROFILE }));

  const { threadId } = contract.startCoordinator.output.parse(await loaded.callRpc("startCoordinator", { coordinatorId, request: { ...newThreadRequest(GOAL), providerId: "pi", executionInputSources: { permissionMode: "explicit" }, visibility: "hidden" } }));

  assert.equal(kit.thread(threadId).spawnedWith.visibility, "visible", "the plugin's, as the manager has no chat");
  assert.equal("executionInputSources" in kit.thread(threadId).spawnedWith, false);
});

test("managers created with an auto avatar are each saved with a look no other has, until all 231 are taken; the 232nd shares one", async () => {
  const kit = harness();
  const lookOf = ({ avatar }: { avatar: Avatar }) => `${avatar.shape}/${avatar.hue}`;
  for (let n = 0; n < 231; n++) await kit.rpc.createCoordinator({ profile: { ...PROFILE, name: `Manager ${n}`, avatar: { kind: "auto" } } });

  assert.equal(new Set(kit.store.notStarted().map(lookOf)).size, 231);
  await kit.rpc.createCoordinator({ profile: { ...PROFILE, name: "One more", avatar: { kind: "auto" } } });
  assert.equal(new Set(kit.store.notStarted().map(lookOf)).size, 231, "the 232nd repeats a look");
});

test("two creates sent from the same view of the managers, both auto, are saved with different looks; a chosen look is saved as given, even one another has", async () => {
  const kit = harness();
  const created = await Promise.all([1, 2].map((n) => kit.rpc.createCoordinator({ profile: { ...PROFILE, name: `Manager ${n}`, avatar: { kind: "auto" } } })));
  const [first, second] = created.map(({ coordinatorId }) => kit.store.notStarted().find(({ id }) => id === coordinatorId)?.avatar);
  assert.ok(first && second);
  assert.notDeepEqual([first.shape, first.hue], [second.shape, second.hue]);

  const { coordinatorId } = await kit.rpc.createCoordinator({ profile: { ...PROFILE, name: "Copy", avatar: first } });
  assert.deepEqual(kit.store.notStarted().find(({ id }) => id === coordinatorId)?.avatar, first);
});

test("an edit before the start renames no thread and keeps the whole profile; the start then titles the thread with the new name", async () => {
  const { kit, listed, start, setProfile } = await created();
  const edited: Profile = { name: "Scout", description: null, avatar: { kind: "blob", shape: "cat", hue: "teal", expression: "neutral" } };
  const before = kit.invalidated().length;

  assert.deepEqual(await setProfile(edited), {});

  assert.deepEqual(kit.threadUpdates.asked, []);
  assert.deepEqual((await listed()).notStarted.map(({ name, description, avatar }) => ({ name, description, avatar })), [edited]);
  assert.deepEqual(kit.invalidated().slice(before), [COORDINATORS_TAG]);
  assert.equal(kit.thread(await start()).title, "Scout");
});

test("an edit after the start retitles the thread in bb and replaces the description and avatar the list reads", async () => {
  const { kit, listed, start, setProfile } = await created();
  const threadId = await start();
  const edited: Profile = { name: "Webhooks v2", description: null, avatar: { kind: "blob", shape: "cat", hue: "teal", expression: "neutral" } };

  assert.deepEqual(await setProfile(edited), {});

  assert.equal(kit.thread(threadId).title, "Webhooks v2");
  const [coordinator] = (await listed()).coordinators;
  assert.deepEqual([coordinator?.description, coordinator?.avatar], [null, edited.avatar]);
});

test("an edit of a manager with a chat retitles both its threads: the chat the user sees, and the work thread beside it", async () => {
  const { kit, coordinatorId, start, setProfile } = await created();
  const workThreadId = await start();
  await kit.idle(workThreadId, null);
  const chatThreadId = await kit.chatOn(coordinatorId);

  await setProfile({ ...PROFILE, name: "Webhooks v2" });

  assert.deepEqual([kit.thread(chatThreadId).title, kit.thread(workThreadId).title], ["Webhooks v2", "Webhooks v2"]);
});

test("a rename, before the start, in bb's sidebar after it, or through an edit, never changes the avatar, through a reload too", async () => {
  const { kit, coordinatorId, listed, start, setProfile } = await created();
  await setProfile({ ...PROFILE, name: "Scout" });
  assert.deepEqual((await listed()).notStarted.map(({ name, avatar }) => [name, avatar]), [["Scout", PROFILE.avatar]]);

  const threadId = await start();
  kit.thread(threadId).title = "Renamed in bb";
  kit.reload();
  assert.deepEqual(kit.store.coordinator(coordinatorId)?.avatar, PROFILE.avatar);

  await setProfile({ ...PROFILE, name: "Webhooks v3" });
  assert.deepEqual([kit.thread(threadId).title, kit.store.coordinator(coordinatorId)?.avatar], ["Webhooks v3", PROFILE.avatar]);
});

test("an edit or a start of a regional manager that doesn't exist is refused as not found, and renames and spawns nothing", async () => {
  const { kit, setProfile } = await created();
  const missing = coordinatorIdSchema.parse("0d3b8f5e-1c2a-4e6f-8a9b-7c5d3e1f2a40");

  await assert.rejects(setProfile(PROFILE, missing), { code: "not_found" });
  await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId: missing, request: newThreadRequest(GOAL) }), { code: "not_found" });
  assert.deepEqual([kit.threadUpdates.asked, kit.spawned()], [[], 0]);
});

test("an edit bb refuses to rename writes nothing of the profile", async () => {
  const { kit, listed, start, setProfile } = await created();
  const threadId = await start();
  kit.thread(threadId).deletedAt = 5_000;

  await assert.rejects(setProfile({ name: "Gone", description: "Never kept", avatar: { kind: "blob", shape: "ghost", hue: "red", expression: "neutral" } }));
  const [coordinator] = (await listed()).coordinators;
  assert.deepEqual([coordinator?.description, coordinator?.avatar], [PROFILE.description, PROFILE.avatar]);
});

test("two edits at once land one after the other, so the profile is the later one whole", async () => {
  const { kit, listed, start, setProfile } = await created();
  const threadId = await start();
  const first: Profile = { name: "First", description: "First", avatar: { kind: "blob", shape: "ghost", hue: "red", expression: "neutral" } };
  const second: Profile = { name: "Second", description: "Second", avatar: { kind: "blob", shape: "star", hue: "blue", expression: "neutral" } };
  kit.threadUpdates.holding = true;

  const both = Promise.all([setProfile(first), setProfile(second)]);
  await settled();
  assert.deepEqual(kit.threadUpdates.asked, ["First"], "the second edit waits for the first");
  kit.threadUpdates.holding = false;
  kit.threadUpdates.held.splice(0).forEach((release) => release());
  await both;

  assert.equal(kit.thread(threadId).title, "Second");
  const [coordinator] = (await listed()).coordinators;
  assert.deepEqual([coordinator?.description, coordinator?.avatar], [second.description, second.avatar]);
});

test("Delete removes a regional manager not started yet, and refuses one with a thread, which bb archives or deletes", async () => {
  const { kit, coordinatorId, listed } = await created();
  const { coordinatorId: other, threadId } = await kit.startManager("Cron");

  assert.deepEqual(await kit.rpc.deleteCoordinator({ coordinatorId }), {});
  await assert.rejects(async () => kit.rpc.deleteCoordinator({ coordinatorId: other }), { code: "conflict" });

  assert.deepEqual((await listed()).notStarted, []);
  assert.equal(kit.store.startOf(coordinatorId), null);
  assert.equal(kit.store.coordinator(other)?.threadId, threadId);
});

/** A harness over its own database, holding "Janitor" as 0.3.0 left it: its thread `status`, flagged unless not `flagged`, no GOAL.md. */
async function as030(status: "pending" | "idle", { flagged = true } = {}) {
  const { storage } = memoryStorage();
  const kit = harness(undefined, undefined, storage);
  const { coordinatorId, threadId } = await kit.startManager("Janitor");
  heldAs030(storage, coordinatorId, flagged);
  rmSync(goalFile(kit, coordinatorId));
  kit.thread(threadId).status = status;
  return { kit, coordinatorId, threadId };
}

test("a 0.3.0 regional manager whose only user message is the placeholder, run or held, flag set or cleared, becomes one not started yet: queue emptied, thread archived without the role; its goal then starts a new thread", async () => {
  for (const [status, flagged] of [["idle", true], ["idle", false], ["pending", true]] as const) {
    const { kit, coordinatorId, threadId: held } = await as030(status, { flagged });
    if (status === "idle") kit.turnRequested(held, PLACEHOLDER);
    kit.heldPlaceholder(held);

    await kit.upgrade030();

    assert.deepEqual([kit.queued(held), kit.thread(held).archivedAt !== null, kit.store.roleOfThread(held)], [[], true, null]);
    assert.deepEqual(kit.store.notStarted().map(({ id, name }) => [id, name]), [[coordinatorId, "Janitor"]]);
    assert.deepEqual([kit.store.coordinators(), existsSync(goalFile(kit, coordinatorId)), kit.sendAttempts(), kit.warnings()], [[], false, [], []]);
    const { threadId } = await kit.rpc.startCoordinator({ coordinatorId, request: newThreadRequest(GOAL) });
    assert.deepEqual([threadId === held, kit.thread(threadId).title, readFileSync(goalFile(kit, coordinatorId), "utf8")], [false, "Janitor", GOAL]);
  }
});

test("a 0.3.0 regional manager that had a real message from the user keeps its thread and role, its queued placeholder taken out; a missing GOAL.md becomes that first message, one that exists stays", async () => {
  for (const kept of [null, "The goal as 0.3.0 wrote it"]) {
    const { kit, coordinatorId, threadId } = await as030("idle");
    if (kept !== null) writeFileSync(goalFile(kit, coordinatorId), kept);
    kit.turnRequested(threadId, PLACEHOLDER, "plugin");
    kit.turnRequested(threadId, "Tidy the repo's stale branches");
    kit.turnRequested(threadId, "And its labels");
    kit.heldPlaceholder(threadId);

    await kit.upgrade030();

    assert.deepEqual([kit.queued(threadId), kit.thread(threadId).archivedAt, kit.store.coordinator(coordinatorId)?.threadId], [[], null, threadId]);
    assert.equal(readFileSync(goalFile(kit, coordinatorId), "utf8"), kept ?? "Tidy the repo's stale branches");
    assert.deepEqual(kit.store.upgradeCandidates().map(({ flagged }) => flagged), [false]);
  }
});

test("the upgrade leaves a regional manager this release started as it is, even with no GOAL.md", async () => {
  const kit = harness();
  const { coordinatorId, threadId } = await kit.startManager("Current");
  rmSync(goalFile(kit, coordinatorId));
  kit.turnRequested(threadId, "Current", "plugin");

  await kit.upgrade030();

  assert.deepEqual([kit.store.coordinator(coordinatorId)?.threadId, kit.thread(threadId).archivedAt, existsSync(goalFile(kit, coordinatorId))], [threadId, null, false]);
});

test("a 0.3.0 regional manager whose spawn never bound a thread becomes one not started yet, so it can be started or deleted", async () => {
  const { storage } = memoryStorage();
  const kit = harness(undefined, undefined, storage);
  const coordinatorId = await kit.createManager("Unbound");
  heldAs030(storage, coordinatorId);
  assert.equal(kit.store.startOf(coordinatorId), null, "before the upgrade it is neither started nor not started");

  await kit.upgrade030();

  assert.deepEqual(kit.store.notStarted().map(({ id, name }) => [id, name]), [[coordinatorId, "Regional manager"]]);
  assert.deepEqual(await kit.rpc.deleteCoordinator({ coordinatorId }), {});
});

test("an upgrade bb fails is tried again by the next call, as the next tick makes it, and one that went through is never run again", async () => {
  const { kit, coordinatorId, threadId: held } = await as030("pending");
  kit.heldPlaceholder(held);
  kit.queueReads.failure = new Error("bb is restarting");

  await kit.upgrade030();
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, held, "it waits as it was");
  assert.match(kit.warnings().join("\n"), /bb is restarting/);

  kit.queueReads.failure = null;
  await kit.upgrade030();
  assert.deepEqual([kit.thread(held).archivedAt !== null, kit.store.notStarted().map(({ id }) => id)], [true, [coordinatorId]]);

  kit.queueReads.failure = new Error("never read");
  const warned = kit.warnings().length;
  await kit.upgrade030();
  assert.equal(kit.warnings().length, warned, "a pass that went through leaves nothing to run");
});

test("a goal sent on a level below Medium, as the composer gives a model that lists only Low, is refused with what to pick and spawns nothing; the same goal on High starts it", async () => {
  const { kit, coordinatorId, listed } = await created();

  for (const reasoningLevel of ["low", "none"]) {
    await assert.rejects(async () => kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(GOAL), reasoningLevel } }), {
      code: "invalid",
      message: `A regional manager runs on Medium reasoning or higher, and this one would start on ${reasoningLevel}. Pick a model that supports Medium or higher, and set its reasoning to Medium or more.`,
    });
  }
  assert.equal(kit.spawned(), 0);
  assert.deepEqual((await listed()).notStarted.map(({ id }) => id), [coordinatorId]);

  const { threadId } = await kit.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest(GOAL), reasoningLevel: "high" } });
  assert.equal(kit.thread(threadId).execution?.reasoningLevel, "high");
});
