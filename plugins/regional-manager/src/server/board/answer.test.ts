// Answers the user gave outside a question's card, which the regional manager records with
// crew_record_answer, and questions it withdraws as moot with crew_withdraw_question: each leaves
// Needs you, an answer recorded has the effect one given in the card has, and neither wakes the manager.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinatorContract } from "../../contract.ts";
import { decisionIdSchema, type Outcome } from "../../model/decision.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { coordinating, startedAgent, toCap } from "../testing/flows.ts";
import { isRefusal, ISSUE, newSubmission, settled, textOf, threadIn } from "../testing/helpers.ts";

type Kit = Awaited<ReturnType<typeof coordinating>>["kit"];

const d1 = decisionIdSchema.parse("d1");
const WEB_1 = issueIdSchema.parse("WEB-1");
const QUESTION = "Target main or release/2?";
const CAP_CHOICES = '"Accept as is, file follow-ups", "One more round", "Cancel the issue"';

/** A regional manager, its thread idle, that filed WEB-1 in Backlog and asked QUESTION (d1) on it. */
async function askedOnWeb1() {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);
  assert.match(textOf(await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], issue: "WEB-1" }, threadId)), /^Asked the user d1/);
  await kit.call("crew_catch_up", {}, threadId);
  kit.thread(threadId).status = "idle";
  const doorbells = kit.doorbellsSent(threadId).length;
  return { kit, threadId, coordinatorId, newDoorbells: () => kit.doorbellsSent(threadId).slice(doorbells) };
}

/** WEB-1 on the board as the app reads it: its lane's reason, and how many issues wait on the user. */
async function needsYou(kit: Kit, coordinatorId: CoordinatorId) {
  const board = coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId }));
  return { line: board.issues.find(({ id }) => id === "WEB-1")?.needsYou ?? null, count: (await kit.rpc.needsYou({ keys: [coordinatorId] }))[coordinatorId] };
}

/** The user's comment `text` on `issueId`, posted from its tab, by its id. */
async function userComment(kit: Kit, coordinatorId: CoordinatorId, issueId: string, text: string): Promise<string> {
  const { commentId } = await kit.rpc.commentIssue({ coordinatorId, issueId: issueIdSchema.parse(issueId), text, replyTo: null, submission: newSubmission() });
  return commentId;
}

const outcomeOf = (kit: Kit, id = d1): Outcome | null => kit.store.decision(id)?.outcome ?? null;
const at = (kit: Kit, id = d1): number => outcomeOf(kit, id)?.at ?? assert.fail("not settled");

test("crew_record_answer records an answer given in chat on a question naming an issue: it leaves Needs you, issue_read gives it with its source, and nobody is woken", async () => {
  const { kit, threadId, coordinatorId, newDoorbells } = await askedOnWeb1();
  assert.deepEqual(await needsYou(kit, coordinatorId), { line: QUESTION, count: 1 });

  const recorded = await kit.call("crew_record_answer", { decision: "d1", answer: "release/2, and tag it", source: "chat" }, threadId);

  assert.equal(
    textOf(recorded),
    "Recorded the user's answer to d1, given in chat: it has left Needs you on their board, and WEB-1's feed shows it answered in chat. It stays among WEB-1's decisions, which issue_read and the agents you start on it see. Act on it now: recording it doesn't wake you.",
  );
  assert.deepEqual(outcomeOf(kit), { kind: "answered", text: "release/2, and tag it", source: { kind: "chat" }, at: at(kit) });
  assert.deepEqual(await needsYou(kit, coordinatorId), { line: null, count: 0 });
  assert.match(textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId)), /asked the user \(d1\): Target main or release\/2\? They answered in chat at \S+: release\/2, and tag it$/m);
  await settled();
  assert.deepEqual(newDoorbells(), [], "the manager recorded it itself");
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /## Decisions\n\nNone waiting for the user\./);
});

test("crew_record_answer records an answer from the user's comment on the question's issue by its id, and refuses a comment that isn't there or isn't the user's, storing nothing", async () => {
  const { kit, threadId, coordinatorId } = await askedOnWeb1();
  await kit.call("issue_create", { ...ISSUE, title: "Dead letters", status: "backlog" }, threadId);
  const onWeb2 = await userComment(kit, coordinatorId, "WEB-2", "main, please");
  const managers = /m[0-9]+/.exec(textOf(await kit.call("issue_comment", { issue: "WEB-1", text: "Which branch do you want?" }, threadId)))?.[0] ?? assert.fail("no comment id");
  const refusals = [
    [{ source: "m99" }, "crew_record_answer is refused: WEB-1 has no comment m99. issue_read gives every comment on it by its id."],
    [{ source: onWeb2 }, `crew_record_answer is refused: WEB-1 has no comment ${onWeb2}. issue_read gives every comment on it by its id.`],
    [{ source: managers }, `crew_record_answer is refused: ${managers} on WEB-1 isn't the user's, so it holds no answer of theirs. Name the user's comment that answers d1.`],
  ] as const;
  for (const [{ source }, refusal] of refusals) {
    const refused = await kit.call("crew_record_answer", { decision: "d1", answer: "main", source }, threadId);
    assert.ok(isRefusal(refused), source);
    assert.equal(textOf(refused), refusal);
  }
  assert.equal(outcomeOf(kit), null, "nothing was recorded");

  const theirs = await userComment(kit, coordinatorId, "WEB-1", "main, please");
  const recorded = await kit.call("crew_record_answer", { decision: "d1", answer: "main, please", source: theirs }, threadId);
  assert.ok(!isRefusal(recorded), textOf(recorded));
  assert.match(textOf(recorded), new RegExp(`^Recorded the user's answer to d1, given in comment ${theirs}: it has left Needs you on their board, and WEB-1's feed shows it answered in comment ${theirs}\\.`));
  assert.deepEqual(outcomeOf(kit), { kind: "answered", text: "main, please", source: { kind: "comment", commentId: theirs }, at: at(kit) });
});

test("crew_record_answer refuses a question already answered, in its card or by a record, one withdrawn, an unknown id, and a comment as the source of a question naming no issue", async () => {
  const { kit, threadId, coordinatorId } = await askedOnWeb1();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "main" });
  await kit.call("crew_ask_user", { question: "Tag it?", issue: "WEB-1" }, threadId);
  await kit.call("crew_record_answer", { decision: "d2", answer: "Yes", source: "chat" }, threadId);
  await kit.call("crew_ask_user", { question: "Wait for CI?", issue: "WEB-1" }, threadId);
  await kit.call("crew_withdraw_question", { decision: "d3", reason: "CI is gone" }, threadId);
  const refused = async (args: object) => {
    const result = await kit.call("crew_record_answer", { answer: "release/2", source: "chat", ...args }, threadId);
    assert.ok(isRefusal(result), JSON.stringify(args));
    return textOf(result);
  };

  assert.equal(await refused({ decision: "d1" }), "crew_record_answer is refused: d1 was already answered in its card, and that can't be changed.");
  assert.equal(await refused({ decision: "d2" }), "crew_record_answer is refused: d2 was already answered in chat, and that can't be changed.");
  assert.equal(await refused({ decision: "d3" }), "crew_record_answer is refused: d3 was withdrawn (CI is gone), and that can't be changed.");
  assert.equal(await refused({ decision: "d9" }), "You have no question d9. crew_catch_up lists those still waiting.");
  assert.deepEqual(
    kit.store.decisions(coordinatorId).map(({ outcome }) => outcome?.kind === "answered" && outcome.text),
    ["main", "Yes", false],
    "the answers stand",
  );
});

test("crew_record_answer on the plugin's question at the cap unlocks its issue as the same answer in its card does, and refuses words that name no choice, naming them", async () => {
  const atCap = async () => {
    const { kit, threadId, coordinatorId } = await coordinating();
    const { issue, agentThreadId } = await startedAgent(kit, threadId);
    await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
    await kit.call("crew_catch_up", {}, threadId);
    return { kit, threadId, coordinatorId, start: () => kit.call("agent_start", { issue }, threadId) };
  };
  const words = await atCap();
  const own = await words.kit.call("crew_record_answer", { decision: "d1", answer: "Sure, try again", source: "chat" }, words.threadId);
  assert.ok(isRefusal(own));
  assert.equal(
    textOf(own),
    `crew_record_answer is refused: d1 is the plugin's question at WEB-1's cap, and the plugin reads an answer to it only as one of its choices, as written: ${CAP_CHOICES}. Give the one the user chose; if their words choose none, reply to them instead.`,
  );
  assert.equal(outcomeOf(words.kit), null);
  assert.match(textOf(await words.start()), /^agent_start is refused: WEB-1 failed verification 3 times, so the plugin asked the user \(d1\)/, "still locked");

  const inCard = await atCap();
  await inCard.kit.rpc.answerDecision({ coordinatorId: inCard.coordinatorId, decisionId: d1, answer: "One more round" });
  const recorded = await atCap();
  const text = textOf(await recorded.kit.call("crew_record_answer", { decision: "d1", answer: "One more round", source: "chat" }, recorded.threadId));
  assert.match(text, /^Recorded the user's answer to d1, given in chat: it has left Needs you on their board, and WEB-1's feed shows it answered in chat\. They chose one more round for WEB-1: tell its agent what to fix with agent_message, or hand WEB-1 to a fresh agent with agent_start\./);

  for (const run of [inCard, recorded]) {
    const started = await run.start();
    assert.ok(!isRefusal(started), textOf(started));
    assert.ok(threadIn(textOf(started)), "a fresh agent starts on WEB-1");
  }
});

test("crew_record_answer with Accept as is at the cap lets the manager accept the issue into In review, as the same answer in its card does", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
  await kit.call("crew_catch_up", {}, threadId);

  const text = textOf(await kit.call("crew_record_answer", { decision: "d1", answer: "Accept as is, file follow-ups", source: "chat" }, threadId));
  assert.match(text, /They chose to accept WEB-1 as it is, with no further round: run issue_update \{ id: "WEB-1", status: "in-review", decision: "<their answer, and why>" \}/);
  const accepted = await kit.call("issue_update", { id: "WEB-1", status: "in-review", decision: "The user chose to accept it as it is (d1)." }, threadId);
  assert.ok(!isRefusal(accepted), textOf(accepted));
  const board = coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId }));
  assert.equal(board.issues.find(({ id }) => id === "WEB-1")?.status, "in-review");
});

test("crew_withdraw_question takes the manager's own open question off Needs you with its reason, and refuses the plugin's cap question, an answered one and an unknown id", async () => {
  const { kit, threadId, coordinatorId, newDoorbells } = await askedOnWeb1();
  const withdrawn = await kit.call("crew_withdraw_question", { decision: "d1", reason: "Superseded: they chose release/2 in chat" }, threadId);

  assert.equal(textOf(withdrawn), "Withdrew d1: it has left Needs you on their board, and WEB-1's feed shows it withdrawn, with your reason. It takes no answer now: if it matters again, ask anew with crew_ask_user.");
  assert.deepEqual(outcomeOf(kit), { kind: "withdrawn", reason: "Superseded: they chose release/2 in chat", at: at(kit) });
  assert.deepEqual(await needsYou(kit, coordinatorId), { line: null, count: 0 });
  assert.match(textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId)), /asked the user \(d1\): Target main or release\/2\? Withdrawn at \S+, unanswered: Superseded: they chose release\/2 in chat$/m);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /## Decisions\n\nNone waiting for the user\./);
  await settled();
  assert.deepEqual(newDoorbells(), []);
  await assert.rejects(async () => kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "main" }), { code: "conflict", message: "d1 was already answered or withdrawn; an answer can't be changed." });

  const again = await kit.call("crew_withdraw_question", { decision: "d1", reason: "Again" }, threadId);
  assert.equal(textOf(again), "crew_withdraw_question is refused: d1 was withdrawn (Superseded: they chose release/2 in chat), and that can't be changed.");
  await kit.call("crew_ask_user", { question: "Tag it?", issue: "WEB-1" }, threadId);
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decisionIdSchema.parse("d2"), answer: "Yes" });
  assert.equal(textOf(await kit.call("crew_withdraw_question", { decision: "d2", reason: "Moot" }, threadId)), "crew_withdraw_question is refused: d2 was already answered in its card, and that can't be changed.");
  assert.equal(textOf(await kit.call("crew_withdraw_question", { decision: "d9", reason: "Moot" }, threadId)), "You have no question d9. crew_catch_up lists those still waiting.");
});

test("crew_withdraw_question refuses the plugin's question at the cap, which still locks its issue", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await toCap(kit, threadId, coordinatorId, issue, agentThreadId);

  const refused = await kit.call("crew_withdraw_question", { decision: "d1", reason: "Moot" }, threadId);
  assert.ok(isRefusal(refused));
  assert.equal(textOf(refused), "crew_withdraw_question is refused: d1 is the plugin's question at WEB-1's cap, which the user decides. If they answered it in your thread or a comment, record it with crew_record_answer.");
  assert.equal(outcomeOf(kit), null);
  assert.ok(isRefusal(await kit.call("agent_start", { issue }, threadId)), "still locked");
});

test("a withdrawn question holds nothing: its issue is ready in catch-up, and agent_start and agent_message on it go on as though it was never asked", async () => {
  const { kit, threadId } = await askedOnWeb1();
  await kit.call("issue_update", { id: "WEB-1", status: "todo" }, threadId);
  await kit.call("crew_withdraw_question", { decision: "d1", reason: "Decided otherwise" }, threadId);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /\nReady: WEB-1\.\n/);

  const started = await kit.call("agent_start", { issue: "WEB-1" }, threadId);
  assert.ok(!isRefusal(started), textOf(started));
  const agent = /\ba[0-9]+\b/.exec(textOf(started))?.[0] ?? assert.fail("no agent id");
  const messaged = await kit.call("agent_message", { agent, text: "Target release/2." }, threadId);
  assert.ok(!isRefusal(messaged), textOf(messaged));
});

test("canceling an issue withdraws the manager's open questions on it as issue canceled: none waits under Needs you, and its feed reads them withdrawn", async () => {
  const { kit, threadId, coordinatorId } = await askedOnWeb1();
  await kit.call("crew_ask_user", { question: "Tag it?", issue: "WEB-1" }, threadId);
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decisionIdSchema.parse("d2"), answer: "Yes" });

  const canceled = await kit.call("issue_update", { id: "WEB-1", status: "canceled" }, threadId);
  assert.ok(!isRefusal(canceled), textOf(canceled));

  assert.deepEqual(outcomeOf(kit), { kind: "withdrawn", reason: "issue canceled", at: at(kit) });
  assert.equal(outcomeOf(kit, decisionIdSchema.parse("d2"))?.kind, "answered", "an answered one stays answered");
  assert.deepEqual(await needsYou(kit, coordinatorId), { line: null, count: 0 });
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /## Decisions\n\nNone waiting for the user\./);
  const feed = await kit.rpc.issueFeed({ coordinatorId, issueId: WEB_1 });
  const asked = feed.entries.flatMap((entry) => (entry.kind === "decision" && entry.decision.kind === "asked" ? [entry.decision.outcome?.kind] : []));
  assert.deepEqual(asked, ["withdrawn", "answered"]);
});
