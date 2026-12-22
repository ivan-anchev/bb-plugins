// What the board's read sends of an issue's Jira ticket: exactly its key and link, or null.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coordinating } from "../testing/flows.ts";
import { ISSUE } from "../testing/helpers.ts";

test("a row sends its Jira ticket as exactly its key and link, or null without one, through the board's RPC", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  await kit.call("issue_create", { ...ISSUE, jira: { key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" } }, threadId);
  await kit.call("issue_create", { ...ISSUE, title: "Dead letters" }, threadId);

  const [ticketed, plain] = (await kit.rpc.board({ coordinatorId })).issues;
  assert.deepEqual(Object.keys(ticketed?.jira ?? assert.fail("no ticket on WEB-1")).sort(), ["key", "url"], "only what the badge reads");
  assert.deepEqual(ticketed.jira, { key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" });
  assert.equal(plain?.jira, null);

  await kit.call("issue_update", { id: "WEB-1", jira: null }, threadId);
  assert.equal((await kit.rpc.board({ coordinatorId })).issues[0]?.jira, null, "cleared, it sends null");
});
