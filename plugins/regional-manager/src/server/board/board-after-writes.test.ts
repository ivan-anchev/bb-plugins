import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinatorContract } from "../../contract.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { HEAD } from "../testing/fake-bb/environments.ts";
import { coordinating } from "../testing/flows.ts";
import { ISSUE, settled, textOf, threadIn } from "../testing/helpers.ts";
import { memoryStorage } from "../testing/memory-storage.ts";
import { failWrites } from "../testing/test-store.ts";

type Kit = Awaited<ReturnType<typeof coordinating>>["kit"];

const DONE = { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD };
const PASSES = { criteria: [{ criterion: 1, result: "pass", shows: "Ran it.", evidence: "# pass 3" }], findings: [] };

async function boardOf(kit: Kit, coordinatorId: CoordinatorId) {
  return coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId }));
}

async function rowOf(kit: Kit, coordinatorId: CoordinatorId, id: string) {
  const { status, headline, needsYou } = (await boardOf(kit, coordinatorId)).issues.find((issue) => issue.id === id) ?? assert.fail(`no row ${id}`);
  return { status, headline, needsYou };
}

function checkOf(kit: Kit, coordinatorId: CoordinatorId, issue: string) {
  return kit.store.record(coordinatorId, issueIdSchema.parse(issue)).at(-1)?.check ?? assert.fail(`${issue} has no check`);
}

test("each board read after a write to an issue's record shows it: a handoff, its review, its verdict, a question asked and answered, and a status change", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const call = async (tool: string, input: object, from = threadId) => textOf(await kit.call(tool, input, from));
  await call("issue_create", ISSUE);
  await call("issue_create", { ...ISSUE, title: "Pick a queue" });
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "todo");

  const agentThreadId = threadIn(await call("agent_start", { issue: "WEB-1" }));
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "in-progress");

  kit.reviewers.reportAtOnce = false;
  await call("agent_handoff", DONE, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  await settled();
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "reviewing", "the handoff and its check");

  const { review } = checkOf(kit, coordinatorId, "WEB-1");
  const reviewerThreadId = review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
  await call("issue_review", { findings: [] }, reviewerThreadId);
  await kit.idle(reviewerThreadId, "Reviewed.");
  await settled();
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "verifying", "the check's review");

  const { verdict } = checkOf(kit, coordinatorId, "WEB-1");
  const verifierThreadId = verdict.state === "running" ? verdict.verifierThreadId : assert.fail(`the verdict is ${verdict.state}`);
  await call("issue_verdict", PASSES, verifierThreadId);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();
  assert.deepEqual(await rowOf(kit, coordinatorId, "WEB-1"), { status: "in-review", headline: "✓ Verified: Retries land with backoff", needsYou: null }, "the check's verdict");

  await call("issue_update", { id: "WEB-1", status: "done" });
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "done", "accepted");

  await call("crew_ask_user", { issue: "WEB-2", question: "Queue or inline?", options: ["Queue", "Inline"] });
  const asked = await boardOf(kit, coordinatorId);
  assert.deepEqual([asked.decisions.map(({ question, outcome }) => [question, outcome]), asked.issues.find(({ id }) => id === "WEB-2")?.needsYou], [[["Queue or inline?", null]], "Queue or inline?"]);

  const [decision] = asked.decisions;
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decision?.id ?? assert.fail("no decision"), answer: "Queue" });
  const answered = await boardOf(kit, coordinatorId);
  assert.deepEqual([answered.decisions.map(({ outcome }) => outcome?.kind), answered.issues.find(({ id }) => id === "WEB-2")?.needsYou], [["answered"], null]);

  await call("issue_update", { id: "WEB-2", status: "canceled" });
  assert.equal((await rowOf(kit, coordinatorId, "WEB-2")).status, "canceled");
});

test("each board read after a parent's final check is written shows it: started, then passed", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const call = async (tool: string, input: object) => textOf(await kit.call(tool, input, threadId));
  await call("issue_create", { ...ISSUE, title: "Card vault", doneCriteria: ["npm run vault-suite passes on the default branch"] });
  await call("issue_create", { ...ISSUE, title: "Vault schema", parent: "WEB-1" });
  const builder = threadIn(await call("agent_start", { issue: "WEB-2" }));
  kit.thread(threadId).status = "idle";
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "in-progress");

  kit.github.prs.set(kit.thread(builder).environmentBranchName ?? assert.fail("no branch"), { number: 41, state: "MERGED", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
  kit.repo.origin.set("main", "b".repeat(40));
  kit.clock.now += 10 * 60_000;
  await kit.tick();
  await settled();
  assert.deepEqual(await rowOf(kit, coordinatorId, "WEB-1"), { status: "verifying", headline: "Final check running", needsYou: null });

  const verdict = kit.store.finalChecks(coordinatorId, issueIdSchema.parse("WEB-1")).at(-1)?.verdict;
  const verifierThreadId = verdict?.state === "running" ? verdict.verifierThreadId : assert.fail(`the final check is ${verdict?.state}`);
  await kit.call("issue_verdict", PASSES, verifierThreadId);
  await kit.idle(verifierThreadId, "Done.");
  await settled();
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "done");
});

test("a handoff whose check fails to write leaves the board as it was, and its retry shows on the next read", async () => {
  const { db, storage } = memoryStorage();
  const { kit, threadId, coordinatorId } = await coordinating({ storage });
  await kit.call("issue_create", ISSUE, threadId);
  const agentThreadId = threadIn(textOf(await kit.call("agent_start", { issue: "WEB-1" }, threadId)));
  assert.equal((await rowOf(kit, coordinatorId, "WEB-1")).status, "in-progress");

  const restore = failWrites(db, "INSERT", "checks");
  await assert.rejects(kit.call("agent_handoff", DONE, agentThreadId), /forced failure/);
  assert.deepEqual([(await rowOf(kit, coordinatorId, "WEB-1")).status, kit.store.record(coordinatorId, issueIdSchema.parse("WEB-1"))], ["in-progress", []], "no handoff was kept");

  restore();
  kit.reviewers.reportAtOnce = false;
  await kit.call("agent_handoff", DONE, agentThreadId);
  await settled();
  assert.deepEqual([(await rowOf(kit, coordinatorId, "WEB-1")).status, kit.store.record(coordinatorId, issueIdSchema.parse("WEB-1")).length], ["reviewing", 1]);
});
