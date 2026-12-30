import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinating, startedAgent } from "../testing/flows.ts";

const BLOCKED = { status: "blocked", summary: "Needs the retry budget", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };

test("a row sends its agent's environment and the lines and files its latest handoff counted, read from the store with no call to bb's git plugin", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const { agentThreadId } = await startedAgent(kit, threadId);
  const environmentId = kit.environment(agentThreadId);
  const row = async () => (await kit.rpc.board({ coordinatorId })).issues[0] ?? assert.fail("no row");

  const before = await row();
  assert.deepEqual(before.agent, { id: "a1", threadId: agentThreadId, environmentId });
  assert.equal(before.changesAtHandoff, null, "nothing handed off yet");

  kit.git.allChanges.set(environmentId, { insertions: 439, deletions: 104, fileCount: 22 });
  await kit.call("agent_handoff", BLOCKED, agentThreadId);
  const calls = kit.git.calls.length;
  assert.deepEqual((await row()).changesAtHandoff, { additions: 439, deletions: 104, fileCount: 22 });

  await kit.startTurn(agentThreadId);
  kit.git.offline.add(environmentId);
  await kit.call("agent_handoff", BLOCKED, agentThreadId);
  const afterUnread = kit.git.calls.length;
  assert.deepEqual((await row()).changesAtHandoff, { additions: 439, deletions: 104, fileCount: 22 }, "a handoff that read no changes keeps the last one counted");
  assert.equal(calls + 1, afterUnread, "only the handoff read bb's git plugin");

  await kit.rpc.board({ coordinatorId });
  assert.equal(kit.git.calls.length, afterUnread, "board reads never call bb's git plugin");
});
