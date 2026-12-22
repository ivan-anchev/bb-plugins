import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinatorContract } from "../../../contract.ts";
import { boardGroups, laneOf } from "../../../model/board/board-groups.ts";
import { answerOf, decisionIdSchema } from "../../../model/decision.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { HEAD } from "../../testing/fake-bb/environments.ts";
import { coordinating, startedAgent } from "../../testing/flows.ts";
import { doorbellOf, isRefusal, settled, textOf } from "../../testing/helpers.ts";

const QUESTION = "Merge #436 and release 0.74.0?";
const REFUSED = "Claude Code's auto mode refused `npm run release -- regional-manager` as a destructive action, so nothing ran.";
const DONE = { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD };
const PASS = { criteria: [{ criterion: 1, result: "pass", shows: "Ran it.", evidence: "# pass 1" }], findings: [], triage: [] };
const d1 = decisionIdSchema.parse("d1");
const WEB_1 = issueIdSchema.parse("WEB-1");

async function holding({ verify = false } = {}) {
  const { kit, threadId, coordinatorId } = await coordinating({ verify });
  const { agentThreadId } = await startedAgent(kit, threadId, { title: "Add retries" });
  kit.thread(threadId).status = "idle";
  const board = async () => coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId }));
  const row = async () => (await board()).issues[0] ?? assert.fail("no issue on the board");
  const ask = async () => textOf(await kit.call("agent_ask_user", { question: QUESTION, context: REFUSED, options: ["Release it", "Hold"], recommended: "Release it" }, agentThreadId));
  return { kit, threadId, coordinatorId, agentThreadId, board, row, ask };
}

test("an agent asking with agent_ask_user flags its issue Needs you with the question as its line, with no prompt pending in its thread, and the feed names the agent", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, board, row, ask } = await holding();

  assert.equal(await ask(), "Asked the user d1 in WEB-1's feed; WEB-1 waits under Needs you on their board until they answer. Their answer wakes your regional manager, which is told to pass it on to you. End your turn now: don't wait for it here.");
  await kit.idle(agentThreadId, "I asked the user whether to release.");
  await settled();

  assert.equal(kit.thread(agentThreadId).hasPendingInteraction, false, "bb holds no prompt of the agent's");
  assert.deepEqual([(await row()).needsYou, laneOf(await row())], [QUESTION, "needs-you"]);
  const shown = await board();
  assert.deepEqual(boardGroups(shown.decisions, shown.issues, { showEmpty: false }).map(({ lane, rows }) => [lane, rows.map((each) => each.kind)]), [["needs-you", ["issue"]]], "the issue it flags, and no row of its own");
  assert.deepEqual(await kit.rpc.needsYou({ keys: [coordinatorId] }), { [coordinatorId]: 1 });
  assert.deepEqual((await kit.rpc.openIssues({ keys: [coordinatorId] }))[coordinatorId]?.needsYou.map(({ id, reason }) => [id, reason]), [["WEB-1", QUESTION]]);

  const asked = (await kit.rpc.issueFeed({ coordinatorId, issueId: WEB_1 })).entries.flatMap((entry) => (entry.kind === "decision" && entry.decision.kind === "asked" ? [entry.decision] : []));
  assert.deepEqual(asked.map(({ id, question, context, askedBy, recommended }) => ({ id, question, context, askedBy, recommended })), [{ id: d1, question: QUESTION, context: REFUSED, askedBy: "a1", recommended: "Release it" }]);

  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(caughtUp, /### WEB-1 "Add retries" \(a1\) ended its turn without a handoff\n\nAt \S+ It waits for the user's answer to d1 \(Merge #436 and release 0\.74\.0\?\), which it asked with agent_ask_user: the issue is under Needs you, and their answer wakes you to pass it on\. Its last answer/);
  assert.match(caughtUp, /^- d1 on WEB-1, asked by its agent a1 \S+: Merge #436 and release 0\.74\.0\? Options: "Release it", "Hold"\.$/m);
});

test("the user's answer to an agent's question is recorded on its issue, clears Needs you, and wakes the manager with the answer and who to pass it to", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, row, ask } = await holding();
  await ask();
  await kit.idle(agentThreadId, "I asked the user whether to release.");
  await settled();
  await kit.call("crew_catch_up", {}, threadId);
  kit.thread(threadId).status = "idle";

  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "Release it" });
  await settled();

  assert.equal(answerOf(kit.store.decision(d1) ?? assert.fail("no decision"))?.text, "Release it");
  assert.match(textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId)), /- \S+: a1 asked the user \(d1\): Merge #436 and release 0\.74\.0\? The recommended option was "Release it"\. They answered at \S+: Release it$/m);
  assert.deepEqual([(await row()).needsYou, laneOf(await row())], [null, "in-progress"]);
  assert.deepEqual(await kit.rpc.needsYou({ keys: [coordinatorId] }), { [coordinatorId]: 0 });

  assert.equal(kit.doorbellsDelivered(threadId).at(-1), doorbellOf(`The user answered a1's question d1 on WEB-1: ${QUESTION}`));
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(caughtUp, /### The user answered a1's question d1 on WEB-1\n\nAt \S+ It asked: Merge #436 and release 0\.74\.0\? It offered: "Release it", "Hold"\. They chose "Release it"\.\n\na1 waits for it: pass it on with agent_message, in their words\./);
  assert.match(caughtUp, /## Decisions\n\nNone waiting for the user\./);
});

test("an agent whose release command was refused asks the user for approval and ends its turn: its Done issue waits under Needs you with the question, with no prompt pending", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, row, ask } = await holding({ verify: true });
  kit.reviewers.reportAtOnce = true;
  await kit.call("agent_handoff", DONE, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  const verdict = kit.store.latestHandoff(coordinatorId, (kit.store.agents(coordinatorId)[0] ?? assert.fail("no agent")).id)?.check?.verdict;
  const verifierThreadId = verdict?.state === "running" ? verdict.verifierThreadId : assert.fail("no verifier running");
  await kit.call("issue_verdict", PASS, verifierThreadId);
  await kit.idle(verifierThreadId, "Verdict returned.");
  const branch = kit.thread(agentThreadId).environmentBranchName ?? assert.fail("no branch");
  kit.github.prs.set(branch, { number: 436, state: "MERGED", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
  kit.clock.now += 60_000;
  await kit.tick();
  await settled();
  assert.deepEqual([(await row()).status, (await row()).needsYou], ["done", null], "Done, and waiting on nobody");

  assert.equal(textOf(await kit.call("agent_message", { agent: "a1", text: "Release 0.74.0." }, threadId)), "Sent to a1.");
  assert.match(await ask(), /^Asked the user d1 in WEB-1's feed/);
  await kit.idle(agentThreadId, "Auto mode refused the release command. I asked the user for approval.");
  await settled();

  assert.equal(kit.thread(agentThreadId).hasPendingInteraction, false, "the refusal left no prompt pending");
  assert.deepEqual([(await row()).status, (await row()).needsYou, laneOf(await row())], ["done", QUESTION, "needs-you"]);
  assert.deepEqual(await kit.rpc.needsYou({ keys: [coordinatorId] }), { [coordinatorId]: 1 });
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /\(a1\) answered your message\n\nAt \S+ It ended the turn your message started with [^\n]+ It waits for the user's answer to d1 /);
});

test("agent_ask_user is refused to a thread that is no agent and to an agent that no longer holds its issue, and asks nothing", async () => {
  const { kit, threadId, coordinatorId, agentThreadId } = await holding();

  const manager = await kit.call("agent_ask_user", { question: QUESTION }, threadId);
  assert.ok(isRefusal(manager));
  assert.equal(textOf(manager), "agent_ask_user is refused: only an agent of a regional manager asks the user with it, and this thread is not one. Carry on without it.");

  assert.match(textOf(await kit.call("agent_stop", { agent: "a1" }, threadId)), /^a1 is stopped/);
  const stopped = await kit.call("agent_ask_user", { question: QUESTION }, agentThreadId);
  assert.ok(isRefusal(stopped));
  assert.equal(textOf(stopped), "agent_ask_user is refused and nothing was asked: you no longer hold WEB-1 (you were stopped). Stop here.");
  assert.deepEqual(kit.store.decisions(coordinatorId), []);
});

test("agent_ask_user refuses a recommended option that is not one of its options, and asks nothing", async () => {
  const { kit, coordinatorId, agentThreadId } = await holding();

  const refused = await kit.call("agent_ask_user", { question: QUESTION, options: ["Release it", "Hold"], recommended: "Ship it" }, agentThreadId);
  assert.ok(isRefusal(refused));
  assert.equal(textOf(refused), 'agent_ask_user is refused: recommended "Ship it" is not one of the options, "Release it", "Hold". Give one of them as written, or leave recommended out.');
  assert.deepEqual(kit.store.decisions(coordinatorId), []);
});
