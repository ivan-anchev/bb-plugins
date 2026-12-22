// issue_search and the earlier issues issue_create names, through the tools as a regional manager,
// its agents and its verifiers call them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HEAD } from "../../testing/fake-bb/environments.ts";
import { coordinating } from "../../testing/flows.ts";
import { isRefusal, issueIn, settled, textOf, threadIn } from "../../testing/helpers.ts";

const HANDED = { did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };
const PR_URL = "https://github.com/acme/webhooks/pull/41";

/** A regional manager, with helpers to file issues and search them as it does. */
async function managing({ verify = true } = {}) {
  const { kit, threadId, coordinatorId } = await coordinating({ verify });
  const call = async (tool: string, input: object) => textOf(await kit.call(tool, input, threadId));
  /** Files a build issue titled `title` (its description `description`); its id. */
  const file = async (title: string, description = "Plain words.", fields: object = {}) =>
    issueIn(await call("issue_create", { kind: "build", title, description, brief: "Do it.", doneCriteria: ["npm test passes"], ...fields }));
  const search = (query: string) => call("issue_search", { query });
  /** The ids issue_search lists for `query`, in its order. */
  const idsFound = async (query: string) => [...(await search(query)).matchAll(/^- ([A-Z]+-\d+) /gm)].map(([, id]) => id);
  return { kit, threadId, coordinatorId, call, file, search, idsFound };
}

test("issue_search finds a closed issue by a word of its title, and its line says how it ended", async () => {
  const { call, file, search } = await managing();
  const id = await file("Retry failed webhooks");
  await file("Show the board");
  await call("issue_update", { id, status: "canceled" });
  assert.equal(await search("webhooks"), `1 issue matches "webhooks", best first. Read one whole with issue_read.\n\n- ${id} "Retry failed webhooks" (Build, Canceled): Canceled`);
});

test("issue_search finds an issue by a word only in a decision, and its matched line quotes that decision", async () => {
  const { call, file, search } = await managing();
  const id = await file("Pick icons for the rail");
  await call("issue_update", { id, decision: "Dropped dot-matrix icons: the user prefers glyphs." });
  await call("issue_update", { id, status: "canceled" });
  assert.equal(
    await search("dot-matrix"),
    `1 issue matches "dot-matrix", best first. Read one whole with issue_read.\n\n- ${id} "Pick icons for the rail" (Build, Canceled): Canceled; 1 decision\n  matched: Dropped dot-matrix icons: the user prefers glyphs.`,
  );
});

test("a matched line quotes a long decision around the word, not only its opening", async () => {
  const { call, file, search } = await managing();
  const id = await file("Pick icons for the rail");
  const opening = `We compared every icon set the team suggested for the rail, ${"weighing contrast, size and how each reads at a glance, ".repeat(3)}and settled it in review.`;
  await call("issue_update", { id, decision: `${opening} Rejected zeppelin icons: too busy at 16 pixels.` });
  const matched = /\n {2}matched: (.*)$/.exec(await search("zeppelin"))?.[1] ?? assert.fail("no matched line");
  assert.ok(opening.length > 200);
  assert.match(matched, /^….* Rejected zeppelin icons: too busy at 16 pixels\.$/);
  assert.ok(matched.length <= 200, `${matched.length} characters`);
});

test("a word in the description, which the line doesn't show, still quotes the decision holding it", async () => {
  const { call, file, search } = await managing();
  const id = await file("Pick icons for the rail", "Consider zeppelin icons.");
  await call("issue_update", { id, decision: "Rejected zeppelin icons." });
  assert.match(await search("zeppelin"), new RegExp(`^- ${id} "Pick icons for the rail" \\(Build, Todo\\): Not started; 1 decision\n {2}matched: Rejected zeppelin icons\\.$`, "m"));
});

test("issue_search finds a merged build issue by a word only in its final handoff summary", async () => {
  const { kit, call, file, search } = await managing({ verify: false });
  const id = await file("Add retries");
  const agentThreadId = threadIn(await call("agent_start", { issue: id }));
  const branch = kit.thread(agentThreadId).environmentBranchName ?? assert.fail("no branch");
  kit.github.prs.set(branch, { number: 41, state: "OPEN", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
  await kit.call("agent_handoff", { status: "done", summary: "Exponential backoff caps at one minute", ...HANDED, headSha: HEAD, prUrl: PR_URL }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  kit.github.prs.set(branch, { number: 41, state: "MERGED", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
  kit.clock.now += 5 * 60_000;
  await kit.tick();
  await settled();
  assert.equal(
    await search("exponential"),
    `1 issue matches "exponential", best first. Read one whole with issue_read.\n\n- ${id} "Add retries" (Build, Done): Merged #41\n  matched: a1's handoff (done): Exponential backoff caps at one minute`,
  );
});

test("issue_search names a research issue's report file", async () => {
  const { kit, call, search } = await managing();
  const id = issueIn(await call("issue_create", { kind: "research", title: "Pick a card vault", description: "Which vault fits.", brief: "Compare vaults." }));
  const agentThreadId = threadIn(await call("agent_start", { issue: id }));
  await kit.call("agent_handoff", { status: "done", summary: "Vault fits our PCI scope", ...HANDED, report: "## Vault\n\nIt fits." }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  assert.match(await search("vault"), new RegExp(`^- ${id} "Pick a card vault" \\(Research, Done\\): [^\\n]*; report reports/${id}\\.md$`, "m"));
});

test("issue_search by an issue's id lists that issue first, then the issues whose words name it", async () => {
  const { file, idsFound } = await managing();
  const first = await file("Add retries");
  const followUp = await file(`Follow-ups from ${first}: cap the backoff`);
  await file("Show the board");
  assert.deepEqual(await idsFound(first), [first, followUp]);
  assert.deepEqual(await idsFound(first.toLowerCase()), [first, followUp], "an id in lower case is the same id");
});

test("a term of four letters or more finds the words it begins; a shorter one only itself", async () => {
  const { file, idsFound } = await managing();
  const verifier = await file("Verifier stalls");
  const verification = await file("Verification report is late");
  const ci = await file("CI flakes on main");
  await file("Circle config drifts");
  assert.deepEqual(new Set(await idsFound("veri")), new Set([verifier, verification]), "a four-letter term");
  assert.deepEqual(new Set(await idsFound("verif")), new Set([verifier, verification]));
  assert.deepEqual(await idsFound("ci"), [ci], "a two-letter term");
  assert.deepEqual(await idsFound("cir"), [], "a three-letter term begins no word");
});

test("issue_search ranks an issue matching a rare word above issues matching a common one", async () => {
  const { file, idsFound } = await managing();
  const rare = await file("Read review threads", "Comments from GitLab are lost.");
  for (let i = 1; i <= 10; i++) await file(`Board lane ${i}`);
  const found = await idsFound("board gitlab");
  assert.equal(found[0], rare);
  assert.equal(found.length, 11);
});

test("issue_search returns at most 12 lines and says how many more match", async () => {
  const { file, search } = await managing();
  for (let i = 1; i <= 15; i++) await file(`Webhook lane ${i}`);
  const text = await search("webhook");
  assert.match(text, /^15 issues match "webhook", best first\./);
  assert.equal([...text.matchAll(/^- /gm)].length, 12);
  assert.match(text, /\n\n3 more match: add words to narrow it\.$/);
});

test("issue_search with no match says so and suggests an id", async () => {
  const { file, search } = await managing();
  await file("Add retries");
  assert.equal(await search("kubernetes"), 'No issue of yours matches "kubernetes". Try other words, or an issue id such as BBP-4.');
});

test("issue_search is the regional manager's alone: an agent and a verifier are refused it", async () => {
  const { kit, coordinatorId, call, file } = await managing();
  const id = await file("Add retries");
  const agentThreadId = threadIn(await call("agent_start", { issue: id }));
  const refusedIn = async (threadId: string) => {
    const result = await kit.call("issue_search", { query: "retries" }, threadId);
    assert.ok(isRefusal(result));
    assert.match(textOf(result), /^issue_search is refused: only a regional manager can use it/);
  };
  await refusedIn(agentThreadId);
  assert.ok(!kit.configurationFor(agentThreadId, {}).tools?.includes("issue_search"), "an agent isn't offered it");

  kit.reviewers.reportAtOnce = true;
  await kit.call("agent_handoff", { status: "done", summary: "Retries land", ...HANDED, headSha: HEAD }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  await settled();
  const agent = kit.store.agents(coordinatorId)[0] ?? assert.fail("no agent");
  const verdict = kit.store.latestHandoff(coordinatorId, agent.id)?.check?.verdict;
  const verifierThreadId = verdict?.state === "running" ? verdict.verifierThreadId : assert.fail(`the verdict is ${verdict?.state}`);
  await refusedIn(verifierThreadId);
});

test("issue_create names an earlier issue sharing two words of its title, never the new issue, and none on one shared word", async () => {
  const { call, file } = await managing();
  const earlier = await file("Retry failed webhooks", "Deliveries for the partners are lost.");
  await call("issue_update", { id: earlier, status: "canceled" });
  await file("Show the board");

  const filed = await call("issue_create", { kind: "build", title: "Retry webhooks with backoff", description: "Plain words." });
  const id = issueIn(filed);
  const [, related = ""] = filed.split("\n\n");
  assert.equal(
    related,
    `Earlier issues that may bear on it:\n- ${earlier} "Retry failed webhooks" (Build, Canceled): Canceled\nRead those that matter with issue_read, and put what its agent needs from them, such as a report's file, in its brief.`,
  );
  assert.doesNotMatch(related, new RegExp(`- ${id} `));

  const lone = await call("issue_create", { kind: "build", title: "Webhook for the dashboard", description: "Plain words." });
  assert.doesNotMatch(lone, /Earlier issues/, "words such as for and the are no shared words");
});

test("issue_create counts one earlier word once, though two terms of the new title begin it", async () => {
  const { call, file } = await managing();
  await file("Builder overhaul");
  assert.doesNotMatch(await call("issue_create", { kind: "build", title: "Build builder dashboard", description: "Plain words." }), /Earlier issues/);
});

test("issue_create names an earlier issue sharing two words though more than a search's worth of issues share one", async () => {
  const { call, file } = await managing();
  const earlier = await file("Retry webhooks");
  for (let i = 1; i <= 40; i++) await file(`Retry operation ${i}`);
  for (let i = 1; i <= 40; i++) await file(`Webhooks endpoint ${i}`);
  for (let i = 1; i <= 12; i++) await file(`HMAC signing ${i}`);
  const filed = await call("issue_create", { kind: "build", title: "Retry webhooks HMAC", description: "Plain words." });
  assert.match(filed, new RegExp(`\n\nEarlier issues that may bear on it:\n- ${earlier} "Retry webhooks" `));
});

test("issue_create names at most three earlier issues", async () => {
  const { call, file } = await managing();
  for (let i = 1; i <= 5; i++) await file(`Retry webhooks ${i}`);
  const filed = await call("issue_create", { kind: "build", title: "Retry webhooks again", description: "Plain words." });
  const related = filed.split("\n\n")[1] ?? assert.fail(`no related issues in: ${filed}`);
  assert.equal([...related.matchAll(/^- /gm)].length, 3);
});

test("issue_create still files, and says earlier issues weren't looked up, when bb's thread list can't be read", async () => {
  const { kit, call, file } = await managing();
  await call("agent_start", { issue: await file("Retry failed webhooks") });
  kit.threadLists.failure = new Error("bb is down");
  const filed = await call("issue_create", { kind: "build", title: "Retry webhooks with backoff", description: "Plain words." });
  assert.match(filed, /^Filed WEB-2 \(build\) in Todo\. Link: [^\n]+\n\nEarlier issues that may bear on it weren't looked up: reading your issues from bb failed \(bb is down\)\. Look for them with issue_search\.$/);
  kit.threadLists.failure = null;
  assert.match(await call("issue_read", { id: "WEB-2" }), /Retry webhooks with backoff/);
});
