// The three answers to the plugin's question at an issue's cap, end to end: the options it offers,
// what each answer tells the regional manager, and what accepting the issue as it is does after.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinatorContract } from "../../contract.ts";
import { agentIdSchema } from "../../model/agent/agent.ts";
import { decisionIdSchema } from "../../model/decision.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { HEAD } from "../testing/fake-bb/environments.ts";
import { coordinating, failsVerification, startedAgent, toCap } from "../testing/flows.ts";
import { isRefusal, settled, textOf, threadIn } from "../testing/helpers.ts";

type Kit = Awaited<ReturnType<typeof coordinating>>["kit"];

const d1 = decisionIdSchema.parse("d1");
const a2 = agentIdSchema.parse("a2");
const ACCEPT = "Accept as is, file follow-ups";
const MUST_FIX = { title: "The backoff never caps", file: "src/retry.ts", line: 42, severity: "must-fix", claim: "The backoff never caps." };
const SHOULD_FIX = { title: "The jitter is computed twice", file: "src/retry.ts", line: 7, severity: "should-fix", claim: "The jitter is computed twice." };

/**
 * A regional manager whose issue WEB-1 reached its cap: its agent a1 failed verification twice, then
 * a fresh agent a2 handed off done on pull request #41, its CI `ci`, and its reviewer reported a
 * must-fix and a should-fix, which the verifier upheld while every criterion passed, so the must-fix
 * failed it, as did any `blocking` defect the verifier found.
 */
async function capped({ ci = "SUCCESS", blocking = [] }: { ci?: "SUCCESS" | "FAILURE"; blocking?: object[] } = {}) {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  const fresh = threadIn(textOf(await kit.call("agent_start", { issue }, threadId)));
  await openPr(kit, fresh, "OPEN", ci);
  await failsOnMustFix(kit, coordinatorId, fresh, { findings: [MUST_FIX, SHOULD_FIX] }, [ANCHORED, { finding: 2, result: "confirmed", reason: "Both calls sit on line 7." }], blocking);
  return { ...(await managed(kit, threadId, coordinatorId)), coordinatorId, fresh };
}

/** The regional manager in `threadId` idle, with its catch-up and an accept as the cap's answer orders it. */
async function managed(kit: Kit, threadId: string, coordinatorId: CoordinatorId) {
  kit.thread(threadId).status = "idle";
  const catchUp = async () => textOf(await kit.call("crew_catch_up", {}, threadId));
  const accept = async () => kit.call("issue_update", { id: "WEB-1", status: "in-review", decision: "The user chose to accept it as it is (d1)." }, threadId);
  const row = async () => coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId })).issues.find(({ id }) => id === "WEB-1");
  return { kit, threadId, catchUp, accept, row };
}

/** The catch-up's section on the answer to d1. */
const answeredIn = (text: string): string => /### The user answered d1[^]*?(?=\n### |\n## |$)/.exec(text)?.[0] ?? assert.fail("no answer in the catch-up");

/** What the plugin sent agents since `from` (kit.sent()'s index), that asks one to merge. */
const mergeAsks = (kit: Kit, from: number): string[] => kit.sent().slice(from).map((args) => JSON.stringify(args)).filter((sent) => /merge/i.test(sent));

/** The verifier's word on MUST_FIX: it holds, and breaks the brief. */
const ANCHORED = { finding: 1, result: "anchored", anchor: "brief", reason: "The brief says retries back off; this never stops doubling." };

/** a2, in `agentThreadId`, hands off done, its reviewer reports `review`, and its verifier passes every criterion but triages as `triage`, so an anchored finding fails it, as does any `blocking` defect it found. */
async function failsOnMustFix(kit: Kit, coordinatorId: CoordinatorId, agentThreadId: string, review: object, triage: readonly object[], blocking: readonly object[] = []): Promise<void> {
  const check = () => kit.store.latestHandoff(coordinatorId, a2)?.check ?? assert.fail("no check");
  kit.reviewers.reportAtOnce = false;
  await kit.call("agent_handoff", { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  await settled();
  const reviewing = check().review;
  const reviewer = reviewing.state === "running" ? reviewing.reviewerThreadId : assert.fail(`the review is ${reviewing.state}`);
  assert.match(textOf(await kit.call("issue_review", review, reviewer)), /^Review recorded/);
  await kit.idle(reviewer, "Reviewed.");
  await settled();
  const { verdict, criteria } = check();
  const verifier = verdict.state === "running" ? verdict.verifierThreadId : assert.fail(`the verdict is ${verdict.state}`);
  const passes = criteria.map((_, i) => ({ criterion: i + 1, result: "pass", shows: "Ran it.", evidence: "# pass" }));
  assert.match(textOf(await kit.call("issue_verdict", { criteria: passes, findings: [], triage, blocking }, verifier)), /^Verdict recorded/);
  await kit.idle(verifier, "Verdict returned.");
  await settled();
  kit.reviewers.reportAtOnce = true;
}

/** GitHub reports pull request #41, in `state`, its CI `ci`, on the branch of the agent in `agentThreadId`, and the PR watch reads it. */
async function openPr(kit: Kit, agentThreadId: string, state: "OPEN" | "MERGED" | "CLOSED", ci: "SUCCESS" | "FAILURE" = "SUCCESS"): Promise<void> {
  const branch = kit.thread(agentThreadId).environmentBranchName ?? assert.fail("no branch");
  kit.github.prs.set(branch, { number: 41, state, isDraft: false, reviewDecision: null, head: HEAD, rollup: ci, failed: ci === "FAILURE" ? ["test"] : [] });
  kit.clock.now += 5 * 60_000; // why five minutes: the PR watch polls a quiet pull request no more often.
  await kit.tick();
  await settled();
}

test("a third failed verification asks the user with three options, in order: accept as is filing follow-ups, one more round, and cancel the issue; its question names all three", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await toCap(kit, threadId, coordinatorId, issue, agentThreadId);

  const board = coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId }));
  const [asked = assert.fail("nothing asked"), ...more] = board.decisions;
  assert.deepEqual(more, []);
  assert.deepEqual(asked.options, [ACCEPT, "One more round", "Cancel the issue"].map((label) => ({ label, details: null })));
  assert.match(asked.question, /^✗ Failed verification, 0 of 1 criteria passed\. WEB-1 has failed verification 3 times, its cap, and nothing goes back to an agent until you answer: accept it as is into In review and file what it leaves open as a follow-up, give it one more round, or cancel it and close its pull request\.$/);
});

test("answering Accept as is tells the regional manager to accept it into In review with issue_update, whatever it failed on, and to ask no agent to merge", async () => {
  const { kit, threadId, coordinatorId, catchUp } = await capped();
  await catchUp();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: ACCEPT });
  await settled();

  assert.match(kit.doorbellsSent(threadId).at(-1) ?? "", /- The user answered d1, the plugin's question at WEB-1's cap: accept it as is into In review, with no further round, and file what it leaves open as a follow-up$/);
  const answered = answeredIn(await catchUp());
  assert.match(answered, /^### The user answered d1, the plugin's question at WEB-1's cap\n\nAt \S+ It asked: ✗ A must-fix review finding upheld, 1 of 1 criteria passed\. [^\n]+ It offered: "Accept as is, file follow-ups", "One more round", "Cancel the issue"\. They chose "Accept as is, file follow-ups"\.\n\n/);
  assert.match(answered, /They chose to accept WEB-1 as it is, with no further round: run issue_update \{ id: "WEB-1", status: "in-review", decision: "<their answer, and why>" \}, whatever its last verdict failed on\. It puts WEB-1 In review until its pull request merges, and files what that verdict left open, [^\n]+ as one follow-up: file no other\. Merging stays the user's call, so ask no agent to merge it\./);
  assert.doesNotMatch(answered, /agent_message|agent_start|issue_create/, "no agent is sent to merge, and the accept files the follow-up");
});

test("answering Accept as is, then merging before the regional manager catches up, reads WEB-1 Done and offers no issue_update step", async () => {
  const { kit, coordinatorId, fresh, catchUp, row } = await capped();
  await catchUp();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: ACCEPT });
  await settled();
  await openPr(kit, fresh, "MERGED");
  assert.equal((await row())?.status, "done");

  const answered = answeredIn(await catchUp());
  assert.match(answered, /They chose "Accept as is, file follow-ups"\.\n\nWEB-1 is Done now, so their choice leaves nothing to do on it\.\n*$/);
  assert.doesNotMatch(answered, /issue_update|in-review/);
});

test("after Accept as is, an accept of a verdict that failed a criterion puts the issue In review with one follow-up listing that criterion and the verifier's reason; with any other answer it is still refused", async () => {
  const setUp = async (answer: string | null) => {
    const { kit, threadId, coordinatorId } = await coordinating();
    const { issue, agentThreadId } = await startedAgent(kit, threadId);
    await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
    const run = await managed(kit, threadId, coordinatorId);
    await run.catchUp();
    if (answer !== null) await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer });
    await settled();
    return { ...run, coordinatorId };
  };

  const unanswered = await setUp(null);
  const locked = await unanswered.accept();
  assert.ok(isRefusal(locked), "refused while the question is open");
  assert.match(textOf(locked), /^WEB-1 failed verification 3 times, so the plugin asked the user \(d1\)/);
  const round = await setUp("One more round");
  const refused = await round.accept();
  assert.ok(isRefusal(refused), "refused after One more round");
  assert.match(textOf(refused), /^WEB-1's latest verdict failed on more than review findings \(1 of 1 criteria didn't pass\), so it can't be accepted as it is: before the user answers at its cap, only a failure on review findings alone can\./);
  assert.equal((await round.row())?.status, "in-progress");

  const { kit, coordinatorId, accept, row } = await setUp(ACCEPT);
  const sentBefore = kit.sent().length;
  const accepted = await accept();
  assert.ok(!isRefusal(accepted), textOf(accepted));
  assert.match(textOf(accepted), /is filed as \[WEB-2\]/);
  assert.equal((await row())?.status, "in-review");
  assert.match((await row())?.headline ?? "", /^Accepted with follow-ups: /);
  const followUp = kit.store.issue(coordinatorId, issueIdSchema.parse("WEB-2")) ?? assert.fail("no follow-up");
  assert.match(followUp.description, /^A failed criterion left open when WEB-1 was accepted as it is\./);
  assert.match(followUp.brief ?? "", /- Criterion: .+ \(failed\)\n {2}The verifier: Ran it\.\n {2}# fail 1/);
  assert.deepEqual(kit.store.issues(coordinatorId).map(({ id }) => id), ["WEB-1", "WEB-2"], "exactly one follow-up");
  assert.deepEqual(mergeAsks(kit, sentBefore), [], "no agent was asked to merge");
});

test("after Accept as is, an accept of a verdict that failed CI puts the issue In review with one follow-up listing the CI failure; before the answer it is refused", async () => {
  const { kit, coordinatorId, catchUp, accept, row } = await capped({ ci: "FAILURE" });
  const checked = kit.store.latestHandoff(coordinatorId, a2)?.check?.verdict;
  assert.equal(checked?.state === "returned" && checked.settlement.kind === "checked" && checked.settlement.ci.kind, "fail", "the third verdict failed CI");
  await catchUp();
  assert.ok(isRefusal(await accept()), "refused while the question is open");
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: ACCEPT });
  await settled();
  const accepted = await accept();
  assert.ok(!isRefusal(accepted), textOf(accepted));
  assert.equal((await row())?.status, "in-review");
  assert.match((await row())?.headline ?? "", /^Accepted with follow-ups: /);
  const brief = kit.store.issue(coordinatorId, issueIdSchema.parse("WEB-2"))?.brief ?? assert.fail("no follow-up");
  assert.match(brief, /- CI failed on #41: `test`\./);
  assert.match(brief, /`src\/retry\.ts:42` \(must-fix\): The backoff never caps\./);
  assert.deepEqual(kit.store.issues(coordinatorId).map(({ id }) => id), ["WEB-1", "WEB-2"], "exactly one follow-up");
});

test("an accept at the cap of a failure on a criterion lists CI's failure on that commit, read from its pull request after the verdict settled", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  const fresh = await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
  const checked = kit.store.latestHandoff(coordinatorId, a2)?.check?.verdict;
  assert.equal(checked?.state === "returned" && checked.settlement.kind === "checked" && checked.settlement.ci.kind, "none", "settled before any CI was read");
  await openPr(kit, fresh, "OPEN", "FAILURE");
  const { catchUp, accept } = await managed(kit, threadId, coordinatorId);
  await catchUp();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: ACCEPT });
  await settled();
  const accepted = await accept();
  assert.ok(!isRefusal(accepted), textOf(accepted));
  const followUp = kit.store.issue(coordinatorId, issueIdSchema.parse("WEB-2")) ?? assert.fail("no follow-up");
  assert.match(followUp.description, /^A failed criterion and a CI failure left open when WEB-1 was accepted as it is\./);
  assert.match(followUp.brief ?? "", /- CI failed on #41: `test`\./);
});

test("an accept at the cap of a failure on a must-fix and a blocking defect files exactly one follow-up listing each, and the merge makes the issue Done", async () => {
  const defect = { title: "Retries drop the payload", claim: "A retried delivery sends an empty body.", anchor: "bug", steps: ["Send a webhook", "Fail its first delivery"] };
  const { kit, coordinatorId, fresh, catchUp, accept, row } = await capped({ blocking: [defect] });
  await catchUp();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: ACCEPT });
  await settled();
  await catchUp();
  const sentBefore = kit.sent().length;
  const accepted = await accept();
  assert.ok(!isRefusal(accepted), textOf(accepted));
  assert.match((await row())?.headline ?? "", /^Accepted with follow-ups: /);
  const brief = kit.store.issue(coordinatorId, issueIdSchema.parse("WEB-2"))?.brief ?? assert.fail("no follow-up");
  assert.match(brief, /- Retries drop the payload \(blocks, [^\n]+\): A retried delivery sends an empty body\./);
  assert.match(brief, /`src\/retry\.ts:42` \(must-fix\): The backoff never caps\./);
  assert.match(brief, /`src\/retry\.ts:7` \(should-fix\): The jitter is computed twice\./);
  assert.equal(brief.split("A retried delivery sends an empty body.").length - 1, 1, "the defect listed once");
  assert.deepEqual(kit.store.issues(coordinatorId).map(({ id }) => id), ["WEB-1", "WEB-2"], "exactly one follow-up");
  assert.deepEqual(mergeAsks(kit, sentBefore), [], "no agent was asked to merge");

  await openPr(kit, fresh, "MERGED");
  assert.equal((await row())?.status, "done");
});

test("an accept at the cap that leaves nothing open, a failure on its checkout alone, files no follow-up and reads Accepted as is", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  const fresh = threadIn(textOf(await kit.call("agent_start", { issue }, threadId)));
  kit.git.changedFiles.set(kit.environment(fresh), 1);
  await failsOnMustFix(kit, coordinatorId, fresh, { findings: [] }, []);
  const { catchUp, accept, row } = await managed(kit, threadId, coordinatorId);
  assert.match((await row())?.headline ?? "", /^✗ Not the claimed commit on a clean tree: /);
  await catchUp();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: ACCEPT });
  await settled();
  const accepted = await accept();
  assert.ok(!isRefusal(accepted), textOf(accepted));
  assert.match(textOf(accepted), /It left nothing open to file: [^.]+\. No follow-up was filed\./);
  assert.equal((await row())?.status, "in-review");
  assert.match((await row())?.headline ?? "", /^Accepted as is: /);
  assert.deepEqual(kit.store.issues(coordinatorId).map(({ id }) => id), ["WEB-1"], "no follow-up");
});

test("an answer in the user's own words tells the regional manager to read it: In review or no more rounds is their accept, which then goes through; One more round's text offers neither", async () => {
  const words = await capped();
  await words.catchUp();
  await words.kit.rpc.answerDecision({ coordinatorId: words.coordinatorId, decisionId: d1, answer: "No more rounds, move it to In review" });
  await settled();
  const answered = answeredIn(await words.catchUp());
  assert.match(answered, /Their answer, in their own words:\n\nNo more rounds, move it to In review\n\nThey answered in their own words: read them for what they want\. If they ask for In review, or for no more rounds, that is their accept: run issue_update \{ id: "WEB-1", status: "in-review", [^\n]+ Record their words as the decision\. Any other answer allows one more round for WEB-1\./);
  assert.ok(answered.includes('status: "in-review"') && answered.includes("no more rounds"));
  const accepted = await words.accept();
  assert.ok(!isRefusal(accepted), textOf(accepted));
  assert.equal((await words.row())?.status, "in-review");

  const round = await capped();
  await round.catchUp();
  await round.kit.rpc.answerDecision({ coordinatorId: round.coordinatorId, decisionId: d1, answer: "One more round" });
  await settled();
  const roundText = answeredIn(await round.catchUp());
  assert.ok(!roundText.includes('status: "in-review"') && !roundText.includes("no more rounds"), roundText);
});

test("answering one more round or cancel the issue gives each its own guidance: a round to direct, or stop, close the PR and cancel", async () => {
  const round = await capped();
  await round.catchUp();
  await round.kit.rpc.answerDecision({ coordinatorId: round.coordinatorId, decisionId: d1, answer: "One more round" });
  await settled();
  assert.match(round.kit.doorbellsSent(round.threadId).at(-1) ?? "", /- The user answered d1, the plugin's question at WEB-1's cap: one more round$/);
  assert.match(await round.catchUp(), /They chose one more round for WEB-1: tell its agent what to fix with agent_message, or hand WEB-1 to a fresh agent with agent_start\. If that round fails verification too, the plugin asks them again\./);

  const cancel = await capped();
  await cancel.catchUp();
  await cancel.kit.rpc.answerDecision({ coordinatorId: cancel.coordinatorId, decisionId: d1, answer: "Cancel the issue" });
  await settled();
  assert.match(cancel.kit.doorbellsSent(cancel.threadId).at(-1) ?? "", /- The user answered d1, the plugin's question at WEB-1's cap: stop its agent, close its pull request and cancel it$/);
  const text = await cancel.catchUp();
  assert.match(text, /They chose to cancel WEB-1: stop its agent with agent_stop, if one holds it; close its pull request #41, if it's still open, with `gh pr close 41`; and cancel WEB-1 with issue_update \(status "canceled"\)\./);
  assert.doesNotMatch(text, /no further round|one more round for/);
});

test("answering cancel, then canceling WEB-1 before the regional manager catches up, still leaves the open pull request to close", async () => {
  const { kit, threadId, coordinatorId, catchUp, row } = await capped();
  await catchUp();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "Cancel the issue" });
  await settled();
  assert.match(textOf(await kit.call("agent_stop", { agent: "a2" }, threadId)), /^a2 is stopped/);
  const canceled = await kit.call("issue_update", { id: "WEB-1", status: "canceled" }, threadId);
  assert.ok(!isRefusal(canceled), textOf(canceled));
  assert.equal((await row())?.status, "canceled");

  const answered = answeredIn(await catchUp());
  assert.match(answered, /They chose "Cancel the issue"\.\n\nWEB-1 is Canceled now, so all their choice leaves is to close its pull request #41, if it's still open, with `gh pr close 41`\.\n*$/);
  assert.doesNotMatch(answered, /issue_update|agent_stop|nothing to do/);
});

test("answering cancel on WEB-1 whose pull request the plugin saw closed, then reopened, still leaves its close once WEB-1 is Canceled", async () => {
  const { kit, threadId, coordinatorId, fresh, catchUp, row } = await capped();
  await catchUp();
  await openPr(kit, fresh, "CLOSED");
  await openPr(kit, fresh, "OPEN"); // reopened on GitHub; the plugin no longer reads a pull request it saw closed
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "Cancel the issue" });
  await settled();
  assert.match(textOf(await kit.call("agent_stop", { agent: "a2" }, threadId)), /^a2 is stopped/);
  assert.ok(!isRefusal(await kit.call("issue_update", { id: "WEB-1", status: "canceled" }, threadId)));
  assert.equal((await row())?.status, "canceled");

  const answered = answeredIn(await catchUp());
  assert.match(answered, /WEB-1 is Canceled now, so all their choice leaves is to close its pull request #41, if it's still open, with `gh pr close 41`\.\n*$/);
  assert.doesNotMatch(answered, /nothing to do/);
});

test("answering cancel before the plugin read any pull request names the issue's branch to close it by", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  const fresh = await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
  kit.thread(threadId).status = "idle";
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "Cancel the issue" });
  await settled();
  const branch = kit.thread(fresh).environmentBranchName ?? assert.fail("no branch");
  assert.ok(textOf(await kit.call("crew_catch_up", {}, threadId)).includes(`close its pull request or merge request, if one is open on its branch, with \`gh pr close ${branch}\` on GitHub or \`glab mr close ${branch}\` on GitLab; and cancel WEB-1`));
});
