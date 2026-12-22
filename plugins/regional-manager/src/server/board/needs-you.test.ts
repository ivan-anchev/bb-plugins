import assert from "node:assert/strict";
import { test } from "node:test";
import { needsYouTag } from "../../contract.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { HEAD } from "../testing/fake-bb/environments.ts";
import { coordinating, startedAgent } from "../testing/flows.ts";
import { ISSUE, settled } from "../testing/helpers.ts";
import type { InteractionPayload } from "../testing/fake-threads.ts";
import type { harness } from "../testing/harness.ts";
import { memoryStorage } from "../testing/memory-storage.ts";

const BLOCKED = { status: "blocked", summary: "Needs the retry budget", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };
const QUESTION: InteractionPayload = { kind: "user_question", questions: [{ id: "q1", prompt: "Cap retries at 3 or 5?", shortLabel: "Cap", multiSelect: false, allowFreeText: true, required: true, options: [] }] };

async function needingYou(storage?: ReturnType<typeof memoryStorage>["storage"]) {
  const { kit, threadId, coordinatorId } = await coordinating({ storage });
  const asking = (await startedAgent(kit, threadId, { title: "Add retries" })).agentThreadId;
  await kit.ask(asking, QUESTION);
  const blocked = (await startedAgent(kit, threadId, { title: "Dead letters" })).agentThreadId;
  await kit.call("agent_handoff", BLOCKED, blocked);
  await kit.idle(blocked, "Blocked.");
  await kit.call("issue_create", { ...ISSUE, title: "Webhook schema" }, threadId);
  await kit.call("crew_ask_user", { question: "Keep v1 fields?", options: [], issue: "WEB-3" }, threadId);
  await kit.call("issue_create", { ...ISSUE, title: "Backoff docs" }, threadId);
  await settled();
  return { kit, threadId, coordinatorId, asking, blocked };
}

const onBoard = async (kit: ReturnType<typeof harness>, coordinatorId: CoordinatorId) => (await kit.rpc.board({ coordinatorId })).issues.filter(({ needsYou }) => needsYou !== null).map(({ id }) => id);

async function badgeWithoutBoard(kit: ReturnType<typeof harness>, coordinatorId: CoordinatorId): Promise<number | undefined> {
  kit.threadLists.holding = true;
  const counting = kit.rpc.needsYou({ keys: [coordinatorId] });
  await settled();
  const held = kit.threadLists.held.splice(0);
  kit.threadLists.holding = false;
  held.forEach((release) => release());
  assert.equal(held.length, 0, "the badge's read lists no thread: it builds no board");
  return (await counting)[coordinatorId];
}

test("needsYou counts what the board shows under Needs you, a question pending in an agent's thread included, without building the board", async () => {
  const { kit, coordinatorId } = await needingYou();
  assert.deepEqual(await onBoard(kit, coordinatorId), ["WEB-1", "WEB-2", "WEB-3"], "a question in WEB-1's thread, WEB-2 blocked, a question on WEB-3");
  assert.equal(kit.thread((await kit.rpc.board({ coordinatorId })).issues[0]?.agent?.threadId ?? assert.fail("no agent")).status, "active", "WEB-1's thread kept its status as it asked");

  assert.equal(await badgeWithoutBoard(kit, coordinatorId), 3);
});

test("a question asked in an agent's thread tells an open Board once", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const asking = (await startedAgent(kit, threadId, { title: "Add retries" })).agentThreadId;
  await kit.threadNow(asking);
  await settled();
  const before = kit.invalidated().length;

  await kit.ask(asking, QUESTION);
  await settled();
  assert.deepEqual(kit.invalidated().slice(before).filter((tag) => tag === `board:${coordinatorId}`), [`board:${coordinatorId}`]);
  await kit.threadNow(asking);
  await settled();
  assert.deepEqual(kit.invalidated().slice(before).filter((tag) => tag === `board:${coordinatorId}`), [`board:${coordinatorId}`], "the stream event after it shows the same question");
});

test("a question answered in an agent's thread, with no status change, takes its issue off the badge at the thread's next event", async () => {
  const { kit, coordinatorId, asking } = await needingYou();
  const thread = kit.thread(asking);
  for (const ask of thread.asks) ask.status = "resolved";
  thread.hasPendingInteraction = false;
  const before = kit.invalidated().length;

  await kit.threadNow(asking);
  await settled();

  assert.equal(thread.status, "active");
  assert.ok(kit.invalidated().slice(before).includes(needsYouTag(coordinatorId)), "the badge is told its count moved");
  assert.deepEqual(await onBoard(kit, coordinatorId), ["WEB-2", "WEB-3"]);
  assert.equal(await badgeWithoutBoard(kit, coordinatorId), 2);
});

test("a pull request merged tells an open Board to fetch and takes its issue off the badge at the watch's next read", async () => {
  const { kit, coordinatorId, blocked } = await needingYou();
  const branch = kit.thread(blocked).environmentBranchName ?? assert.fail("no branch");
  kit.github.prs.set(branch, { number: 41, state: "MERGED", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
  const before = kit.invalidated().length;

  kit.clock.now += 60_000;
  await kit.tick();
  await settled();

  const told = kit.invalidated().slice(before);
  assert.ok(told.includes(`board:${coordinatorId}`), "the open Board is told before anything reads its rows");
  assert.ok(told.includes(needsYouTag(coordinatorId)), "the badge is told its count moved");
  assert.deepEqual(await onBoard(kit, coordinatorId), ["WEB-1", "WEB-3"]);
  assert.equal(await badgeWithoutBoard(kit, coordinatorId), 2);
});

test("after a reload, every window's badge counts from what the store kept of the last read: none reads bb's threads, so none builds the board", async () => {
  const { kit, coordinatorId } = await needingYou();
  kit.reload();

  assert.equal(await badgeWithoutBoard(kit, coordinatorId), 3, "the first window");
  assert.equal(await badgeWithoutBoard(kit, coordinatorId), 3, "the next one");
  assert.deepEqual(await onBoard(kit, coordinatorId), ["WEB-1", "WEB-2", "WEB-3"]);
});

test("a badge whose read fails says so rather than zero, and counts once a read succeeds", async () => {
  const { db, storage } = memoryStorage();
  const { kit, threadId, coordinatorId } = await needingYou(storage);
  db.exec("UPDATE coordinators SET needs_you = NULL");
  kit.reload();
  const badge = async () => kit.rpc.needsYou({ keys: [coordinatorId] });

  kit.threadLists.failure = new Error("bb is restarting");
  await assert.rejects(badge(), /Could not read what [\w-]+'s issues say now/, "a store from before the count was kept, and its first read fails");
  kit.threadLists.failure = null;
  assert.deepEqual(await badge(), { [coordinatorId]: 3 });

  kit.threadLists.failure = new Error("bb is restarting");
  await kit.call("crew_ask_user", { question: "Document the backoff?", options: [], issue: "WEB-4" }, threadId);
  await assert.rejects(badge(), /Could not read what [\w-]+'s issues say now/, "a question asked since the last read, which fails");
  kit.threadLists.failure = null;
  assert.deepEqual(await badge(), { [coordinatorId]: 4 });
});
