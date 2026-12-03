// A regional manager's compaction threshold through the RPC its Settings menu calls: read beside
// what bb last measured of its thread's context, and set within bounds, with the manager told on
// its next wake.
import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../../../server.ts";
import { compactionTag, coordinatorContract as contract } from "../../contract.ts";
import { coordinatorIdSchema } from "../../model/role.ts";
import { coordinating, doorbellOf, newThreadRequest, settled, textOf } from "../test-harness.ts";

const CODEX_WINDOW = 258_400;

test("server.ts registers both: the menu reads the default against a codex manager's window and use, a set within bounds reads back, a fractional percent included, and one outside them is refused in the plugin's words", async () => {
  const { kit } = await coordinating();
  const loaded = kit.load(plugin);
  const { coordinatorId } = contract.createCoordinator.output.parse(await loaded.callRpc("createCoordinator", { profile: { name: "Webhooks", description: null, avatar: { kind: "auto" } } }));
  const { threadId } = contract.startCoordinator.output.parse(await loaded.callRpc("startCoordinator", { coordinatorId, request: newThreadRequest("Migrate the webhook service") }));
  kit.thread(threadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };

  assert.deepEqual(await loaded.callRpc("compaction", { coordinatorId }), { compactAt: null, modelContextWindow: CODEX_WINDOW, compactAtTokens: 103_360, usedTokens: 61_250 });

  await loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 30 } });
  assert.deepEqual(await loaded.callRpc("compaction", { coordinatorId }), { compactAt: { kind: "percent", percent: 30 }, modelContextWindow: CODEX_WINDOW, compactAtTokens: 77_520, usedTokens: 61_250 });
  await assert.rejects(loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 95 } }), { code: "invalid", message: "95% can't be set: compact at 10% to 90% of the context window." });
  await assert.rejects(loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 9.5 } }), { code: "invalid", message: "9.5% can't be set: compact at 10% to 90% of the context window." });

  await loaded.callRpc("setCompactAt", { coordinatorId, compactAt: { kind: "percent", percent: 22.5 } });
  assert.deepEqual(await loaded.callRpc("compaction", { coordinatorId }), { compactAt: { kind: "percent", percent: 22.5 }, modelContextWindow: CODEX_WINDOW, compactAtTokens: 58_140, usedTokens: 61_250 });
});

test("with nothing set, a manager bb has measured reads the default, 40% of its window, beside its use", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  kit.thread(threadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };

  assert.deepEqual(await kit.rpc.compaction({ coordinatorId }), { compactAt: null, modelContextWindow: CODEX_WINDOW, compactAtTokens: 103_360, usedTokens: 61_250 });
});

test("before bb has measured a manager's context, the window and use read null, and the default is 400,000 tokens", async () => {
  const { kit, coordinatorId } = await coordinating();

  assert.deepEqual(await kit.rpc.compaction({ coordinatorId }), { compactAt: null, modelContextWindow: null, compactAtTokens: 400_000, usedTokens: null });
});

test("a percent outside 10 to 90, or fewer than 50,000 tokens, is refused and changes nothing; the bounds themselves are taken", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  kit.thread(threadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };
  const before = kit.invalidated().length;

  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "percent", percent: 95 } }), { code: "invalid", message: "95% can't be set: compact at 10% to 90% of the context window." });
  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "percent", percent: 9 } }), { code: "invalid", message: "9% can't be set: compact at 10% to 90% of the context window." });
  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "tokens", tokens: 10_000 } }), { code: "invalid", message: "10,000 tokens can't be set: compact at 50,000 tokens or more." });

  assert.deepEqual(await kit.rpc.compaction({ coordinatorId }), { compactAt: null, modelContextWindow: CODEX_WINDOW, compactAtTokens: 103_360, usedTokens: 61_250 });
  assert.deepEqual(kit.store.unannounced(coordinatorId), [], "nothing to tell the manager");
  assert.deepEqual(kit.invalidated().slice(before), [], "nothing for the menu to read again");

  for (const compactAt of [{ kind: "percent", percent: 10 }, { kind: "percent", percent: 90 }, { kind: "tokens", tokens: 50_000 }] as const) {
    await kit.rpc.setCompactAt({ coordinatorId, compactAt });
    assert.deepEqual((await kit.rpc.compaction({ coordinatorId })).compactAt, compactAt);
  }
});

test("a token count is kept past the window, for the menu to warn of", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  kit.thread(threadId).usage = { usedTokens: 61_250, modelContextWindow: CODEX_WINDOW };

  await kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "tokens", tokens: 600_000 } });

  assert.deepEqual(await kit.rpc.compaction({ coordinatorId }), { compactAt: { kind: "tokens", tokens: 600_000 }, modelContextWindow: CODEX_WINDOW, compactAtTokens: 600_000, usedTokens: 61_250 });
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

  assert.deepEqual(kit.invalidated().slice(before), [compactionTag(coordinatorId), compactionTag(coordinatorId), compactionTag(coordinatorId)]);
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

  await assert.rejects(async () => kit.rpc.compaction({ coordinatorId: unknown }), refused);
  await assert.rejects(async () => kit.rpc.setCompactAt({ coordinatorId: unknown, compactAt: null }), refused);

  const notStarted = coordinatorIdSchema.parse((await kit.rpc.createCoordinator({ profile: { name: "Billing", description: null, avatar: { kind: "auto" } } })).coordinatorId);
  await assert.rejects(async () => kit.rpc.compaction({ coordinatorId: notStarted }), { code: "not_found", message: `There is no started regional manager ${notStarted}.` });
});
