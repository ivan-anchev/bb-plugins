import assert from "node:assert/strict";
import { test } from "node:test";
import { issueIdSchema } from "../../model/issue/issue.ts";
import { coordinating, failsVerification, startedAgent } from "../testing/flows.ts";

const DONE = { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: "0123456789abcdef0123456789abcdef01234567" };
const BLOCKED = { status: "blocked", summary: "Needs the retry budget", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };

test("a row sends its agent's environment and the lines and files its last done handoff counted, read from the store with no call to bb's git plugin", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  const environmentId = kit.environment(agentThreadId);
  const row = async () => (await kit.rpc.board({ coordinatorId })).issues[0] ?? assert.fail("no row");

  const before = await row();
  assert.deepEqual(before.agent, { id: "a1", threadId: agentThreadId, environmentId });
  assert.equal(before.changesAtHandoff, null, "nothing handed off yet");

  kit.git.allChanges.set(environmentId, { insertions: 501, deletions: 110, fileCount: 24 });
  await kit.call("agent_handoff", BLOCKED, agentThreadId);
  assert.equal((await row()).changesAtHandoff, null, "a blocked handoff counts nothing");

  await kit.startTurn(agentThreadId);
  kit.git.allChanges.set(environmentId, { insertions: 439, deletions: 104, fileCount: 22 });
  await failsVerification(kit, coordinatorId, agentThreadId);
  assert.deepEqual((await row()).changesAtHandoff, { additions: 439, deletions: 104, fileCount: 22 });

  kit.git.allChanges.set(environmentId, { insertions: 501, deletions: 110, fileCount: 24 });
  await kit.call("agent_handoff", BLOCKED, agentThreadId);
  kit.git.offline.add(environmentId);
  const calls = kit.git.calls.length;
  assert.deepEqual((await row()).changesAtHandoff, { additions: 439, deletions: 104, fileCount: 22 }, "a blocked fix round leaves the done handoff's count");

  await kit.rpc.board({ coordinatorId });
  assert.equal(kit.git.calls.length, calls, "board reads never call bb's git plugin");
});

test("a row's count is its last done handoff's, so a later done handoff that read no changes shows none, never an earlier one's", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  const environmentId = kit.environment(agentThreadId);
  const row = async () => (await kit.rpc.board({ coordinatorId })).issues[0] ?? assert.fail("no row");

  kit.git.allChanges.set(environmentId, { insertions: 439, deletions: 104, fileCount: 22 });
  await failsVerification(kit, coordinatorId, agentThreadId);
  assert.deepEqual((await row()).changesAtHandoff, { additions: 439, deletions: 104, fileCount: 22 });

  await kit.startTurn(agentThreadId);
  kit.git.offline.add(environmentId);
  await kit.call("agent_handoff", DONE, agentThreadId);
  const handoffs = kit.store.record(coordinatorId, issueIdSchema.parse((await row()).id)).map(({ handoff }) => [handoff.status, handoff.changes]);
  assert.deepEqual(handoffs, [["done", { additions: 439, deletions: 104, fileCount: 22 }], ["done", null]]);
  assert.equal((await row()).changesAtHandoff, null);
});
