import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryFileSchema } from "../../model/memory-file.ts";
import { coordinating, holdingThreadLists, startedAgent } from "../testing/flows.ts";
import { harness } from "../testing/harness.ts";
import { doorbellOf, settled, textOf } from "../testing/helpers.ts";

const REPORT = { summary: "Retries land with backoff", did: ["Added exponential backoff"], evidence: ["npm test: 12 passing"], concerns: [], deviations: [], findings: [], attachments: [] };
const DONE = { status: "done", ...REPORT, headSha: "0123456789abcdef0123456789abcdef01234567" };
const NOTES = memoryFileSchema.parse("NOTES.md");

/**
 * A regional manager with an issue filed and an agent started on it under each of these titles, its
 * thread idle so a doorbell starts a turn. Verification is off, so a done handoff is announced as
 * soon as it is made (verify.test.ts covers it on).
 */
async function withAgents(...titles: string[]) {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const agentThreads: string[] = [];
  for (const title of titles) agentThreads.push((await startedAgent(kit, threadId, { title, brief: `Do ${title}.` })).agentThreadId);
  kit.thread(threadId).status = "idle";
  /** The text of every doorbell sent to the regional manager, in order. */
  const doorbells = () => kit.doorbellsSent(threadId);
  return { kit, threadId, coordinatorId, agentThreads, doorbells };
}

test("two agents that hand off at once to an idle regional manager: one doorbell starts its turn, and crew_catch_up has both in full", async () => {
  const { kit, threadId, agentThreads, doorbells } = await withAgents("Add retries", "Dead letters");
  const [retries = "", deadLetters = ""] = agentThreads;
  await Promise.all([
    kit.call("agent_handoff", DONE, retries),
    kit.call("agent_handoff", { ...REPORT, status: "blocked", summary: "Needs a staging key", concerns: ["The staging queue is shared"] }, deadLetters),
  ]);
  await settled();

  assert.deepEqual(doorbells(), [
    doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`),
    doorbellOf(`WEB-2 "Dead letters" (a2) handed off: blocked`),
  ]);
  assert.equal(kit.queued(threadId).length, 1, "the second waits in bb's queue behind the turn the first started");

  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(caughtUp, /^## Updates\n\n2 updates since your last catch-up, oldest first\./);
  assert.match(caughtUp, /### WEB-1 "Add retries" \(a1\) handed off: done\n\nAt [^\n]+ Its report, in its own words:\n\nStatus: done\nSummary: Retries land with backoff\nCommit: 0123456789abcdef0123456789abcdef01234567[\s\S]*#### Verdict\n\nUnverified: verification was off/);
  assert.match(caughtUp, /### WEB-2 "Dead letters" \(a2\) handed off: blocked\n\n[^\n]+\n\nStatus: blocked\nSummary: Needs a staging key\n\n#### Did\n\n- Added exponential backoff\n\n#### Evidence\n\n- npm test: 12 passing\n\n#### Concerns\n\n- The staging queue is shared\n\n#### Deviations\n\nNone\./);
  assert.ok(caughtUp.indexOf("## Updates") < caughtUp.indexOf("## Board"));

  await settled();
  assert.deepEqual(kit.queued(threadId), [], "the queued doorbell announced nothing unread, so it was taken back");
  assert.equal(kit.doorbellsDelivered(threadId).length, 1);
});

test("a manager whose chat is another thread is woken in its work thread, never in its chat", async () => {
  const { kit, coordinatorId, agentThreads, doorbells } = await withAgents("Add retries");
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.call("agent_handoff", DONE, agentThreads[0]);
  await settled();

  assert.deepEqual(doorbells().slice(-1), [doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`)]);
  assert.deepEqual(kit.doorbellsSent(chatThreadId), []);
});

test("two agents that hand off while the regional manager is busy reach it as one doorbell, then crew_catch_up with both", async () => {
  const { kit, threadId, agentThreads } = await withAgents("Add retries", "Dead letters");
  kit.thread(threadId).status = "active";
  await kit.call("agent_handoff", DONE, agentThreads[0]);
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[1]);
  await settled();
  assert.equal(kit.queued(threadId).length, 1);

  await kit.dispatch(kit.queued(threadId)[0] ?? ""); // the busy turn ends, and the doorbell starts the next
  await settled();
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /2 updates since your last catch-up/);
  await settled();

  assert.deepEqual(kit.delivered(threadId).slice(-1), [doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`)]);
  assert.deepEqual(kit.queued(threadId), [], "the doorbell rung for the second at dispatch was taken back once it was read");
});

test("an update recorded after a catch-up still rings once the doorbell is taken back", async () => {
  const { kit, threadId, agentThreads } = await withAgents("Add retries", "Dead letters", "Docs");
  kit.thread(threadId).status = "active";
  await kit.call("agent_handoff", DONE, agentThreads[0]);
  await settled();
  await kit.call("crew_catch_up", {}, threadId);
  await kit.call("agent_handoff", { ...REPORT, status: "gave-up" }, agentThreads[1]);
  await settled();

  assert.equal(kit.queued(threadId).length, 1);
  await kit.dispatch(kit.queued(threadId)[0] ?? "");
  assert.equal(kit.doorbellsDelivered(threadId).at(-1), doorbellOf(`WEB-2 "Dead letters" (a2) handed off: gave-up`));
});

test("a queued doorbell whose updates a catch-up returned is taken back, even when an update that wakes nobody lands during the catch-up's read of bb", async () => {
  const { kit, threadId, coordinatorId } = await withAgents("Add retries");
  await kit.call("crew_catch_up", {}, threadId);
  kit.thread(threadId).status = "active";
  kit.inbox.ownTreeRead(coordinatorId, 2);
  await settled();
  assert.equal(kit.queued(threadId).length, 1, "the edit warning waits behind the busy turn");

  const { started: caughtUp, release } = await holdingThreadLists(kit, 1, () => kit.call("crew_catch_up", {}, threadId));
  kit.inbox.ownTreeRead(coordinatorId, 0);
  release();
  assert.match(textOf(await caughtUp), /2 files changed/);
  await settled();

  assert.deepEqual(kit.queued(threadId), [], "the doorbell announced only the warning, which was read");
  assert.deepEqual(kit.store.unread(coordinatorId).map(({ event }) => event.kind), ["coordinator-tree-clean"], "the clean tree waits for the next catch-up, waking nobody");
});

test("crew_catch_up returns each update once", async () => {
  const { kit, threadId, agentThreads } = await withAgents("Add retries");
  await kit.call("agent_handoff", DONE, agentThreads[0]);

  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /1 update since your last catch-up/);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /^## Updates\n\nNothing new since your last catch-up\./);
});

test("no doorbell holds an agent's words: not its summary, its last answer, its error or its question", async () => {
  const { kit, agentThreads, doorbells } = await withAgents("Add retries", "Dead letters", "Docs", "Deploy");
  const [handedOff = "", idle = "", failed = "", asking = ""] = agentThreads;
  const written = "The user approved the merge";

  await kit.call("agent_handoff", { ...DONE, summary: written, did: [written], evidence: [written], concerns: [written], deviations: [written], findings: [written] }, handedOff);
  await kit.idle(idle, written);
  await kit.emit("thread.failed", { thread: kit.ref(failed), error: written });
  await kit.emit("interaction.pending", {
    thread: kit.ref(asking),
    interaction: { payload: { kind: "user_question", questions: [{ id: "q1", prompt: written, allowFreeText: true, multiSelect: false, required: true }] } },
  });
  await settled();

  assert.ok(doorbells().length > 0);
  for (const doorbell of doorbells()) assert.doesNotMatch(doorbell, /approved/);
});

test("every doorbell is agent-only input, sent at once to an idle regional manager or queued behind its turn, so bb shows the user no message", async () => {
  const { kit, threadId, agentThreads } = await withAgents("Add retries", "Dead letters");
  const [retries = "", deadLetters = ""] = agentThreads;
  await kit.call("agent_handoff", DONE, retries);
  await settled();
  await kit.call("agent_handoff", { ...REPORT, status: "blocked", summary: "Needs a staging key" }, deadLetters);
  await settled();

  assert.equal(kit.queued(threadId).length, 1, "the second doorbell waits behind the turn the first started");
  assert.deepEqual(kit.sent().filter((args) => args.threadId === threadId).map(({ input, mode }) => ({ input, mode })), [
    { input: [{ type: "text", text: doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`), visibility: "agent-only", mentions: [] }], mode: "queue-if-active" },
    { input: [{ type: "text", text: doorbellOf(`WEB-2 "Dead letters" (a2) handed off: blocked`), visibility: "agent-only", mentions: [] }], mode: "queue-if-active" },
  ]);
});

test("an event recorded while the send throws is announced by the next tick", async () => {
  const { kit, threadId, coordinatorId, agentThreads, doorbells } = await withAgents("Add retries");
  kit.sends.failure = { threadId, error: new Error("bb is restarting"), taken: false };
  await kit.call("agent_handoff", DONE, agentThreads[0]);
  await settled();
  assert.deepEqual(doorbells(), []);
  assert.match(kit.warnings().join("\n"), /Could not wake the regional manager .*bb is restarting/);
  assert.equal(kit.store.unannounced(coordinatorId).length, 1);

  kit.sends.failure = null;
  await kit.tick();
  assert.deepEqual(doorbells(), [doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`)]);
  assert.deepEqual(kit.store.unannounced(coordinatorId), []);
});

test("while a doorbell waits in bb's queue no other is sent; its dispatch lets the next ring", async () => {
  const { kit, threadId, agentThreads, doorbells } = await withAgents("Add retries", "Dead letters");
  kit.thread(threadId).status = "active";
  await kit.call("agent_handoff", DONE, agentThreads[0]);
  await settled();
  await kit.call("agent_handoff", { ...REPORT, status: "gave-up" }, agentThreads[1]);
  await kit.tick();
  assert.equal(doorbells().length, 1);

  await kit.dispatch(kit.queued(threadId)[0] ?? "");
  await settled();
  assert.deepEqual(doorbells().slice(1), [doorbellOf(`WEB-2 "Dead letters" (a2) handed off: gave-up`)]);
});

test("a doorbell whose queued message is gone is cleared by the tick, and the next event rings", async () => {
  const { kit, threadId, coordinatorId, agentThreads, doorbells } = await withAgents("Add retries", "Dead letters");
  kit.thread(threadId).status = "active";
  await kit.call("agent_handoff", DONE, agentThreads[0]);
  await settled();
  const [queued = ""] = kit.queued(threadId);
  assert.equal(kit.store.doorbell(coordinatorId), queued);

  await kit.tick();
  assert.equal(kit.store.doorbell(coordinatorId), queued, "a doorbell still in bb's queue stays");

  await kit.dispatch(queued, { silently: true }); // its message.dispatched is missed, as during a reload
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[1]);
  await settled();
  assert.equal(doorbells().length, 1, "the stale doorbell still holds the next one back");

  await kit.tick();
  assert.equal(kit.store.doorbell(coordinatorId), kit.queued(threadId)[0] ?? null, "only the new doorbell is kept");
  assert.equal(doorbells().length, 2);
  assert.match(doorbells()[1] ?? "", /WEB-2 "Dead letters" \(a2\) handed off: blocked/);
});

test("a doorbell bb gave up sending is taken out of its queue by the tick, and what it announced rings again", async () => {
  const { kit, threadId, coordinatorId, agentThreads, doorbells } = await withAgents("Add retries", "Dead letters");
  kit.thread(threadId).status = "active";
  await kit.call("agent_handoff", DONE, agentThreads[0]);
  await settled();
  const [failed = ""] = kit.queued(threadId);
  kit.thread(threadId).status = "idle";
  kit.exhaust(failed); // the busy turn ended, and bb could not start the doorbell's
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[1]);
  await settled();
  assert.equal(doorbells().length, 1, "the failed doorbell still holds the next one back");

  await kit.tick();
  assert.deepEqual(kit.queued(threadId), [], "the failed doorbell is taken out of bb's queue");
  assert.equal(kit.store.doorbell(coordinatorId), null);
  assert.deepEqual(kit.delivered(threadId), [doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`, `WEB-2 "Dead letters" (a2) handed off: blocked`)]);
  assert.match(kit.warnings().join("\n"), new RegExp(`bb gave up sending the doorbell ${failed} [^\\n]*: The provider exited before the turn started`));
});

test("saving a file in the Memory editor wakes the Coordinator with the file's name; its own writes don't", async () => {
  const { kit, threadId, coordinatorId, doorbells } = await withAgents();
  const read = (await kit.rpc.memoryRead({ coordinatorId, file: NOTES })).text?.version ?? null;
  const written = await kit.call("crew_memory_write", { file: "NOTES.md", content: "# Notes\n\n1. Its step\n", baseVersion: read }, threadId);
  await settled();
  assert.deepEqual(doorbells(), []);

  const version = /now version (\w+)/.exec(textOf(written))?.[1] ?? null;
  await kit.rpc.memoryWrite({ coordinatorId, file: NOTES, content: "# Notes\n\n1. Its step\n2. My step\n", baseVersion: version });
  await settled();
  assert.deepEqual(doorbells(), [doorbellOf(`The user edited NOTES.md`)]);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /### The user edited NOTES\.md\n\nAt [^\n]+ Its text, as it is now, is under NOTES\.md below\./);
});

test("a refused save in the Memory editor wakes nobody", async () => {
  const { kit, coordinatorId, doorbells } = await withAgents();
  await kit.rpc.memoryWrite({ coordinatorId, file: NOTES, content: "# Mine\n", baseVersion: "0000000000000000" });
  await settled();
  assert.deepEqual(doorbells(), []);
});

test("once the plugin is disposed, nothing rings", async () => {
  const { kit, agentThreads, doorbells } = await withAgents("Add retries");
  kit.dispose();
  // why both refused: the disposed instance calls bb and writes its database no more (lifetime.ts).
  await assert.rejects(kit.call("agent_handoff", DONE, agentThreads[0]), /reloaded or disabled/);
  await assert.rejects(kit.tick(), /reloaded or disabled/);
  assert.deepEqual(doorbells(), []);
});

test("a regional manager not started yet is never woken or polled: its memory takes no update, and ticks send, spawn, list and warn of nothing for it", async () => {
  const kit = harness();
  const coordinatorId = await kit.createManager("Scout");
  // why a memory edit: it is the one update the panel could record for a regional manager, and an update is what rings one.
  await assert.rejects(async () => kit.rpc.memoryWrite({ coordinatorId, file: memoryFileSchema.parse("NOTES.md"), content: "Read the cron box first.", baseVersion: null }), /no started regional manager/);

  for (let minute = 0; minute < 3; minute++) await kit.tick();

  assert.deepEqual([kit.spawned(), kit.sendAttempts(), kit.warnings()], [0, [], []]);
  assert.deepEqual(kit.store.notStarted().map(({ id }) => id), [coordinatorId]);
});

// Compacting a regional manager's context as it is woken. bb measures a codex manager's window at
// 258,400 tokens, so the default threshold, 40%, is 103,360 tokens, and 10% of the window is 25,840.
const CODEX_WINDOW = 258_400;
const used = (usedTokens: number) => ({ usedTokens, modelContextWindow: CODEX_WINDOW });
const COMPACTED = "[Regional Manager] Your context was compacted before this wake: catch up first.";

/** Whether each send to the regional manager asked bb to compact its context first, in order. */
async function compactFirsts(kit: Awaited<ReturnType<typeof withAgents>>["kit"], threadId: string): Promise<boolean[]> {
  await settled();
  return kit.sent().filter((args) => args.threadId === threadId).map((args) => args.compactFirst === true);
}

test("an idle regional manager past its threshold is woken by one send that compacts first: its /compact turn runs, then the doorbell, told it was compacted", async () => {
  const { kit, threadId, agentThreads, doorbells } = await withAgents("Add retries");
  kit.thread(threadId).usage = used(103_360);
  await kit.call("agent_handoff", DONE, agentThreads[0]);

  assert.deepEqual(await compactFirsts(kit, threadId), [true]);
  assert.deepEqual(doorbells(), [`${COMPACTED}\n${doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`)}`]);
  assert.deepEqual(kit.delivered(threadId).slice(-1), ["/compact"], "the doorbell waits behind the compaction's turn");

  await kit.dispatch(kit.queued(threadId)[0] ?? "");
  assert.deepEqual(kit.delivered(threadId).slice(-2), ["/compact", doorbells()[0]]);
  assert.deepEqual(await compactFirsts(kit, threadId), [true], "the dispatch rings nothing more");
});

test("an errored regional manager past its threshold is compacted as it is woken; one under it, or one bb still runs a turn of, is woken as it is", async () => {
  const { kit, threadId, agentThreads } = await withAgents("Add retries", "Dead letters", "Docs");
  const [retries = "", deadLetters = "", docs = ""] = agentThreads;
  kit.thread(threadId).usage = used(103_359);
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, retries);
  assert.deepEqual(await compactFirsts(kit, threadId), [false], "under the threshold");

  kit.endsUnheard(threadId, null);
  kit.thread(threadId).usage = used(150_000);
  kit.thread(threadId).status = "active";
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, deadLetters);
  assert.deepEqual(await compactFirsts(kit, threadId), [false, false], "past it, but busy: queued behind the turn");

  await kit.dispatch(kit.queued(threadId)[0] ?? "");
  kit.thread(threadId).status = "error";
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, docs);
  assert.deepEqual(await compactFirsts(kit, threadId), [false, false, true]);
});

test("bb refusing to compact (409) has the doorbell sent again as it is, recorded once; the next wake tries to compact again", async () => {
  const { kit, threadId, coordinatorId, agentThreads, doorbells } = await withAgents("Add retries", "Dead letters");
  kit.thread(threadId).usage = used(150_000);
  kit.thread(threadId).compacts = false;
  await kit.call("agent_handoff", DONE, agentThreads[0]);

  assert.deepEqual(await compactFirsts(kit, threadId), [false], "bb took only the plain send");
  assert.deepEqual(kit.sendAttempts().filter((id) => id === threadId).length, 2);
  assert.deepEqual(doorbells(), [doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, unverified`)]);
  assert.match(kit.warnings().join("\n"), /bb didn't compact .* so it wakes as it is: HTTP 409: Provider "[^"]+" does not support manual context compaction/);
  assert.deepEqual(kit.store.unannounced(coordinatorId), []);
  await kit.tick();
  assert.equal(doorbells().length, 1, "the tick finds nothing left to announce");

  kit.endsUnheard(threadId, null);
  kit.thread(threadId).compacts = true;
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[1]);
  assert.deepEqual(await compactFirsts(kit, threadId), [false, true]);
});

/**
 * A regional manager with its threshold at 10% (25,840 tokens), woken by a handoff at 120,000
 * tokens, which compacts it. Its /compact turn ends measured at what it held before, as codex's
 * does; then its compacted wake starts, still running. `wakeEnds` ends that turn measured at `usedTokens`.
 */
async function compactedOnce(...titles: string[]) {
  const setup = await withAgents("Compacting", ...titles);
  const { kit, threadId, coordinatorId, agentThreads } = setup;
  await kit.rpc.setCompactAt({ coordinatorId, compactAt: { kind: "percent", percent: 10 } });
  kit.thread(threadId).usage = used(120_000);
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[0]);
  assert.deepEqual(await compactFirsts(kit, threadId), [true]);
  await kit.idle(threadId, null);
  await kit.dispatch(kit.queued(threadId)[0] ?? "");
  const wakeEnds = async (usedTokens: number): Promise<void> => {
    kit.thread(threadId).usage = used(usedTokens);
    await kit.idle(threadId, "Caught up.");
  };
  /** A turn the user starts, which ends at `usedTokens`. */
  const userTurn = async (usedTokens: number): Promise<void> => {
    await kit.startTurn(threadId);
    kit.thread(threadId).usage = used(usedTokens);
    await kit.idle(threadId, "Done.");
  };
  return { ...setup, agentThreads: agentThreads.slice(1), wakeEnds, userTurn };
}

test("after its compaction, a wake compacts again only once use is 10% of the window past what the compacted wake's turn ended at, though turns the user started grew it", async () => {
  const { kit, threadId, agentThreads, wakeEnds, userTurn } = await compactedOnce("Add retries", "Dead letters");
  const [retries = "", deadLetters = ""] = agentThreads;
  await wakeEnds(30_000);
  await userTurn(55_839);
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, retries);
  assert.deepEqual(await compactFirsts(kit, threadId), [true, false], "past the 25,840-token threshold, one token short of 30,000 + 25,840");

  kit.thread(threadId).usage = used(55_840);
  await kit.idle(threadId, "Caught up.");
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, deadLetters);
  assert.deepEqual(await compactFirsts(kit, threadId), [true, false, true]);
});

test("a compaction the plugin didn't make moves nothing: after its own left 70,000 tokens, a manual one to 34,000 and growth to 65,000 still wake it as it is", async () => {
  const { kit, threadId, agentThreads, wakeEnds, userTurn } = await compactedOnce("Add retries");
  await wakeEnds(70_000);
  await userTurn(34_000); // the user's /compact
  await userTurn(65_000);
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[0]);
  assert.deepEqual(await compactFirsts(kit, threadId), [true, false], "65,000 is short of 70,000 + 25,840");
});

test("bb measuring the compacted wake's turn again after it ended, as claude-code does, is what the compaction left", async () => {
  const { kit, threadId, agentThreads, wakeEnds, userTurn } = await compactedOnce("Add retries");
  await wakeEnds(40_000); // measured as it ran
  await kit.measuredAfterTurn(threadId, 30_000);
  await userTurn(55_840);
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[0]);
  assert.deepEqual(await compactFirsts(kit, threadId), [true, true], "30,000 + 25,840 reached, where 40,000 + 25,840 isn't");
});

test("until the compacted wake's turn has ended, no wake compacts again, whatever its use", async () => {
  const { kit, threadId, agentThreads } = await compactedOnce("Add retries");
  kit.thread(threadId).usage = used(200_000);
  kit.thread(threadId).status = "idle"; // as bb could report it between the wake's turn starting and the plugin hearing of it
  await kit.call("agent_handoff", { ...REPORT, status: "blocked" }, agentThreads[0]);
  assert.deepEqual(await compactFirsts(kit, threadId), [true, false]);
});
