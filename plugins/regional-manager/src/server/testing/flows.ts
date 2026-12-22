import assert from "node:assert/strict";
import type { CoordinatorId } from "../../model/role.ts";
import { deltaOf } from "../../model/verdict/rounds/delta.ts";
import { HEAD } from "./fake-bb/environments.ts";
import { harness, type Storage } from "./harness.ts";
import type { SpawnBehaviour, StopBehaviour } from "./fake-bb/thread-api.ts";
import { ISSUE, issueIn, MUST_FIX, settled, textOf, threadIn, turnsUntil } from "./helpers.ts";

export async function coordinating({ verify = true, spawns, stops, storage, turnWaitMs }: { verify?: boolean; spawns?: SpawnBehaviour; stops?: StopBehaviour; storage?: Storage; turnWaitMs?: number } = {}) {
  const kit = harness(spawns, stops, storage, turnWaitMs);
  const { threadId } = await kit.startManager("Migrate the webhook service", { verify });
  const role = kit.store.roleOfThread(threadId);
  assert.equal(role?.kind, "coordinator");
  return { kit, threadId, coordinatorId: role.coordinatorId };
}

export async function holdingThreadLists<T>(kit: ReturnType<typeof harness>, reads: number, start: () => T): Promise<{ started: T; release(): void }> {
  kit.threadLists.holding = true;
  const started = start();
  if (!(await turnsUntil(() => kit.threadLists.held.length >= reads))) assert.fail(`${kit.threadLists.held.length} of ${reads} reads of bb's threads were held`);
  return {
    started,
    release() {
      kit.threadLists.holding = false;
      for (const release of kit.threadLists.held.splice(0)) release();
    },
  };
}

export async function startedAgent(kit: ReturnType<typeof harness>, threadId: string, fields: object = {}, start: object = {}): Promise<{ issue: string; agentThreadId: string }> {
  const issue = issueIn(textOf(await kit.call("issue_create", { ...ISSUE, ...fields }, threadId)));
  return { issue, agentThreadId: threadIn(textOf(await kit.call("agent_start", { issue, ...start }, threadId))) };
}

export async function failsVerification(kit: ReturnType<typeof harness>, coordinatorId: CoordinatorId, agentThreadId: string, on: "criterion" | "review" = "criterion", prUrl: string | null = null): Promise<void> {
  const done = { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD, ...(prUrl === null ? {} : { prUrl }) };
  kit.reviewers.reportAtOnce = on === "criterion";
  await kit.call("agent_handoff", done, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  await settled();
  const agent = kit.store.agents(coordinatorId).find(({ threadId }) => threadId === agentThreadId) ?? assert.fail(`no agent in ${agentThreadId}`);
  const check = () => kit.store.latestHandoff(coordinatorId, agent.id)?.check ?? assert.fail("no check");
  const blocking = (): number => {
    const delta = deltaOf(kit.store.record(coordinatorId, agent.issueId).flatMap(({ check: made }) => (made === null || made.id === check().id ? [] : [made])));
    return delta.kind === "after" ? delta.blocking.length : 0;
  };
  const unfixed = on === "review" ? blocking() : 0;
  if (on === "review") {
    const { review } = check();
    const reviewerThreadId = review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
    const earlier = Array.from({ length: unfixed }, (_, i) => ({ finding: i + 1, fixed: false, note: "Still doubles." }));
    await kit.call("issue_review", unfixed === 0 ? { findings: [MUST_FIX] } : { findings: [], earlier }, reviewerThreadId);
    await kit.idle(reviewerThreadId, "Reviewed.");
    await settled();
    kit.reviewers.reportAtOnce = true;
  }
  const { verdict, criteria: all } = check();
  const verifierThreadId = verdict.state === "running" ? verdict.verifierThreadId : assert.fail(`the verdict is ${verdict.state}`);
  const fails = (i: number): boolean => on === "criterion" && i === 0;
  const criteria = all.map((_, i) => ({ criterion: i + 1, result: fails(i) ? "fail" : "pass", shows: "Ran it.", evidence: fails(i) ? "# fail 1" : "# pass" }));
  const anchored = { result: "anchored", anchor: "brief", reason: "The brief says retries back off; this never stops doubling." };
  const triage = on === "review" ? Array.from({ length: Math.max(unfixed, 1) }, (_, i) => ({ finding: i + 1, ...anchored })) : [];
  await kit.call("issue_verdict", { criteria, findings: [], triage }, verifierThreadId);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();
}

export async function toCap(kit: ReturnType<typeof harness>, threadId: string, coordinatorId: CoordinatorId, issue: string, agentThreadId: string, on: "criterion" | "review" = "criterion"): Promise<string> {
  await failsVerification(kit, coordinatorId, agentThreadId, on);
  await failsVerification(kit, coordinatorId, agentThreadId, on);
  const fresh = threadIn(textOf(await kit.call("agent_start", { issue }, threadId)));
  await failsVerification(kit, coordinatorId, fresh, on);
  return fresh;
}
