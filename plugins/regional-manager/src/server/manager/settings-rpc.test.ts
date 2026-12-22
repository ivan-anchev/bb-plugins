// A regional manager's settings through the RPC its Board and Settings menu call: its compaction
// threshold, read beside the context window bb last measured for its thread and set within bounds,
// with the manager told on its next wake; and whether its Board shows its empty statuses, off for
// every manager until the user turns it on, kept per manager and across a reload.
import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../../../server.ts";
import { settingsTag, coordinatorContract as contract } from "../../contract.ts";
import { coordinatorIdSchema } from "../../model/role.ts";
import { memoryStorage } from "../testing/memory-storage.ts";
import { MIGRATIONS } from "../store/migrations.ts";
import { openStore } from "../store/store.ts";
import { coordinating } from "../testing/flows.ts";
import { doorbellOf, newThreadRequest, settled, textOf } from "../testing/helpers.ts";

const CODEX_WINDOW = 258_400;

test("server.ts registers both: the menu reads the default against a codex manager's window, a set within bounds reads back, a fractional percent included, and one outside them is refused in the plugin's words", async () => {
  const { kit } = await coordinating();
  const loaded = kit.load(plugin);
  const { coordinatorId } = contract.createCoordinator.output.parse(await loaded.callRpc("createCoordinator", { profile: { name: "Webhooks", description: null, avatar: { kind: "auto" } } }));
  // why a manager with one thread: a plugin loaded beside the harness gets no desk turns, so a chat's work thread never starts there.
  await loaded.callRpc("startCoordinator", { coordinatorId, request: { ...newThreadRequest("Migrate the webhook service"), providerId: "pi" } });
  const { coordinators } = contract.coordinators.output.parse(await loaded.callRpc("coordinators", {}));
  const workThreadId = coordinators.find(({ id }) => id === coordinatorId)?.workThreadId ?? assert.fail("no work thread started");
  kit.thread(workThreadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };

  assert.deepEqual(await loaded.callRpc("settings", { coordinatorId }), { compactAt: null, modelContextWindow: CODEX_WINDOW, showEmptyStatuses: false });

  await loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 30 } });
  assert.deepEqual(await loaded.callRpc("settings", { coordinatorId }), { compactAt: { kind: "percent", percent: 30 }, modelContextWindow: CODEX_WINDOW, showEmptyStatuses: false });
  await assert.rejects(loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 95 } }), { code: "invalid", message: "95% can't be set: compact at 10% to 90% of the context window." });
  await assert.rejects(loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 9.5 } }), { code: "invalid", message: "9.5% can't be set: compact at 10% to 90% of the context window." });

  await loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 22.5 } });
  assert.deepEqual(await loaded.callRpc("settings", { coordinatorId }), { compactAt: { kind: "percent", percent: 22.5 }, modelContextWindow: CODEX_WINDOW, showEmptyStatuses: false });
});

test("with nothing set, a manager bb has measured reads no threshold set, beside its window", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  kit.thread(threadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };

  assert.deepEqual(await kit.rpc.settings({ coordinatorId }), { compactAt: null, modelContextWindow: CODEX_WINDOW, showEmptyStatuses: false });
});

test("before bb has measured a manager's context, its window reads null", async () => {
  const { kit, coordinatorId } = await coordinating();

  assert.deepEqual(await kit.rpc.settings({ coordinatorId }), { compactAt: null, modelContextWindow: null, showEmptyStatuses: false });
});

test("a percent outside 10 to 90, or fewer than 50,000 tokens, is refused and changes nothing; the bounds themselves are taken", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  kit.thread(threadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };
  const before = kit.invalidated().length;

  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "percent", percent: 95 } }), { code: "invalid", message: "95% can't be set: compact at 10% to 90% of the context window." });
  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "percent", percent: 9 } }), { code: "invalid", message: "9% can't be set: compact at 10% to 90% of the context window." });
  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "tokens", tokens: 10_000 } }), { code: "invalid", message: "10,000 tokens can't be set: compact at 50,000 tokens or more." });

  assert.deepEqual(await kit.rpc.settings({ coordinatorId }), { compactAt: null, modelContextWindow: CODEX_WINDOW, showEmptyStatuses: false });
  assert.deepEqual(kit.store.unannounced(coordinatorId), [], "nothing to tell the manager");
  assert.deepEqual(kit.invalidated().slice(before), [], "nothing for the menu to read again");

  for (const compactAt of [{ kind: "percent", percent: 10 }, { kind: "percent", percent: 90 }, { kind: "tokens", tokens: 50_000 }] as const) {
    await kit.rpc.setCompactAt({ coordinatorId, compactAt });
    assert.deepEqual((await kit.rpc.settings({ coordinatorId })).compactAt, compactAt);
  }
});

test("a token count is kept past the window, for the menu to warn of", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  kit.thread(threadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };

  await kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "tokens", tokens: 600_000 } });

  assert.deepEqual(await kit.rpc.settings({ coordinatorId }), { compactAt: { kind: "tokens", tokens: 600_000 }, modelContextWindow: CODEX_WINDOW, showEmptyStatuses: false });
});

test("a set refreshes the menu and tells the manager with its next wake, without waking it; setting it again tells nothing more", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  kit.thread(threadId).status = "idle";
  const doorbells = kit.doorbellsSent(threadId).length;
  const before = kit.invalidated().length;

  await kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "percent", percent: 30 } });
  await kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "percent", percent: 30 } });
  await kit.rpc.setCompactAt({ coordinatorId, compactAt: null });
  await settled();

  assert.deepEqual(kit.invalidated().slice(before), [settingsTag(coordinatorId), settingsTag(coordinatorId), settingsTag(coordinatorId)]);
  assert.deepEqual(
    kit.store.unannounced(coordinatorId).map(({ event }) => event),
    [
      { kind: "compact-at-changed", compactAt: { kind: "percent", percent: 30 } },
      { kind: "compact-at-changed", compactAt: null },
    ],
  );
  assert.equal(kit.doorbellsSent(threadId).length, doorbells, "no doorbell");

  await kit.rpc.setVerify({ coordinatorId, verify: false });
  await settled();
  assert.deepEqual(kit.doorbellsSent(threadId).slice(doorbells), [
    doorbellOf(
      "The user set your context to be compacted at 30% of your context window",
      "The user set your context to be compacted at the default, 40% of your context window",
      "The user turned verification of done handoffs off",
    ),
  ]);
  const catchUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(catchUp, /### The user set your context to be compacted at 30% of your context window\n\nAt [^\n]+\.\n\n### The user set your context to be compacted at the default, 40% of your context window\n/);
});

test("a manager that doesn't exist, or isn't started, is refused", async () => {
  const { kit } = await coordinating();
  const unknown = coordinatorIdSchema.parse("00000000-0000-4000-8000-000000000000");
  const refused = { code: "not_found", message: `There is no started regional manager ${unknown}.` };

  await assert.rejects(async () => kit.rpc.settings({ coordinatorId: unknown }), refused);
  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId: unknown, compactAt: null }), refused);
  await assert.rejects(async () => kit.rpc.setShowEmptyStatuses({ coordinatorId: unknown, show: true }), refused);

  const notStarted = coordinatorIdSchema.parse((await kit.rpc.createCoordinator({ profile: { name: "Billing", description: null, avatar: { kind: "auto" } } })).coordinatorId);
  await assert.rejects(async () => kit.rpc.settings({ coordinatorId: notStarted }), { code: "not_found", message: `There is no started regional manager ${notStarted}.` });
});

test("empty statuses are hidden for every manager; showing them for one shows on its read only, marks only its settings stale, tells the manager nothing, and outlasts a reload; hiding them hides them again", async () => {
  const { kit, threadId, coordinatorId: first } = await coordinating();
  const { coordinatorId: second } = await kit.startManager("Rotate the signing keys");
  const shown = async () => [(await kit.rpc.settings({ coordinatorId: first })).showEmptyStatuses, (await kit.rpc.settings({ coordinatorId: second })).showEmptyStatuses];
  assert.deepEqual(await shown(), [false, false]);

  const before = kit.invalidated().length;
  const doorbells = kit.doorbellsSent(threadId).length;
  await kit.rpc.setShowEmptyStatuses({ coordinatorId: first, show: true });
  await settled();
  assert.deepEqual(await shown(), [true, false]);
  assert.deepEqual(kit.invalidated().slice(before), [settingsTag(first)]);
  assert.deepEqual(kit.store.unannounced(first), [], "nothing to tell the manager");
  assert.equal(kit.doorbellsSent(threadId).length, doorbells, "no doorbell");

  kit.reload();
  assert.deepEqual(await shown(), [true, false]);

  await kit.rpc.setShowEmptyStatuses({ coordinatorId: first, show: false });
  assert.deepEqual(await shown(), [false, false]);
});

test("a manager stored before empty statuses could be shown has them hidden once the store opens", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((statement) => statement.includes("ADD COLUMN show_empty_statuses"))));
  const manager = coordinatorIdSchema.parse("0b7a4d2e-1c3f-4e5a-8b9c-d0e1f2a3b4c5");
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: manager }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at) VALUES (?, 'ticket-1', 'prj_1', 1, 1000)").run(manager);

  assert.equal(openStore(storage).showsEmptyStatuses(manager), false);
});
