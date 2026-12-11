// Whether a regional manager's Board shows its empty statuses, through the RPC its Settings menu
// calls: off for every manager until the user turns it on, kept per manager, and kept across a reload.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinatorIdSchema } from "../../model/role.ts";
import { memoryStorage } from "../memory-storage.ts";
import { MIGRATIONS } from "../store/migrations.ts";
import { openStore } from "../store/store.ts";
import { coordinating } from "../test-harness.ts";

test("off for every manager; turning it on for one shows on its board only, marks only its board stale, and outlasts a reload; turning it off hides them again", async () => {
  const { kit, coordinatorId: first } = await coordinating();
  const { coordinatorId: second } = await kit.startManager("Rotate the signing keys");
  const shown = async () => [(await kit.rpc.board({ coordinatorId: first })).showEmptyStatuses, (await kit.rpc.board({ coordinatorId: second })).showEmptyStatuses];
  assert.deepEqual(await shown(), [false, false]);

  const before = kit.invalidated().length;
  await kit.rpc.setShowEmptyStatuses({ coordinatorId: first, show: true });
  assert.deepEqual(await shown(), [true, false]);
  assert.ok(kit.invalidated().slice(before).includes(`board:${first}`), "its board reads again");
  assert.ok(!kit.invalidated().slice(before).includes(`board:${second}`), "the other's doesn't");

  kit.reload();
  assert.deepEqual(await shown(), [true, false]);

  await kit.rpc.setShowEmptyStatuses({ coordinatorId: first, show: false });
  assert.deepEqual(await shown(), [false, false]);
});

test("a manager that isn't started is refused", async () => {
  const { kit } = await coordinating();
  const unknown = coordinatorIdSchema.parse("6f1c2b0e-8d4a-4c1e-9f3b-2a7d5e8c9b10");
  await assert.rejects(async () => kit.rpc.setShowEmptyStatuses({ coordinatorId: unknown, show: true }), { code: "not_found" });
});

test("a manager stored before the setting existed has it off once the store opens", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((statement) => statement.includes("ADD COLUMN show_empty_statuses"))));
  const manager = coordinatorIdSchema.parse("0b7a4d2e-1c3f-4e5a-8b9c-d0e1f2a3b4c5");
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: manager }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at) VALUES (?, 'ticket-1', 'prj_1', 1, 1000)").run(manager);

  assert.equal(openStore(storage).showsEmptyStatuses(manager), false);
});
