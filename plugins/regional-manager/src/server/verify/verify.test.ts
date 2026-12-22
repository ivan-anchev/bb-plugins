import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { laneOf } from "../../model/board/board-groups.ts";
import { z } from "zod";
import { handoffIdSchema } from "../../model/agent/handoff.ts";
import { agentIdSchema } from "../../model/agent/agent.ts";
import { decisionIdSchema } from "../../model/decision.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import { memoryFileSchema } from "../../model/memory-file.ts";
import type { Verdict } from "../../model/verdict/verdict.ts";
import type { InteractionPayload } from "../../model/interaction.ts";
import { memoryStorage } from "../testing/memory-storage.ts";
import { levels } from "../testing/fake-bb/catalog.ts";
import { HEAD, LOCAL_HOST } from "../testing/fake-bb/environments.ts";
import { type SendFailure } from "../testing/fake-bb/thread-api.ts";
import { coordinating, failsVerification, startedAgent, toCap } from "../testing/flows.ts";
import { ANCHOR_RULE_TEXT, bbHttpError, doorbellOf, isRefusal, settled, textOf, threadIn, turnsUntil, withoutLinks } from "../testing/helpers.ts";
import { takeUnread } from "../testing/test-store.ts";

const a1 = agentIdSchema.parse("a1");
const i1 = issueIdSchema.parse("WEB-1");
const CRITERIA = ["npm test passes", "npm run lint prints no errors"];
/** A commit after the handed-off one, as a later turn makes it. */
const NEXT_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const DONE = {
  status: "done",
  summary: "Retries land with backoff",
  did: ["Added exponential backoff"],
  evidence: ["npm test: 12 passing, trust me"],
  concerns: [],
  deviations: [],
  findings: [],
  attachments: [],
  headSha: HEAD,
};
const PASSES = {
  criteria: [
    { criterion: 1, result: "pass", shows: "Ran it.", evidence: "$ npm test\n# pass 13\n# fail 0" },
    { criterion: 2, result: "pass", shows: "Ran it.", evidence: "$ npm run lint\n0 problems" },
  ],
  findings: [],
};
const FAILS = {
  ...PASSES,
  criteria: [
    { criterion: 1, result: "fail", shows: "Ran it.", evidence: "$ npm test\nnot ok 13 - backoff caps at 6000\n  expected: 6000\n  actual: 5000\n# fail 1" },
    { criterion: 2, result: "pass", shows: "Ran it.", evidence: "$ npm run lint\n0 problems" },
  ],
};

/** The regional manager's CREW.md in these tests: a crew rule and a section for verifiers, the line a live check looks for among them. */
const CREW = "# Crew rules\n\n- Never touch gitlab.example.com: run nothing against it.\n\n## Verifiers\n\n- Report a creed-qa defect at its Reviewers severity.\n";

/** CREW.md as an agent's, a reviewer's and a verifier's first message carry it: under its own section, its first heading nested below it. */
const CREW_SECTION = `## CREW.md: the rules every agent follows\n\n${CREW.replace("# Crew rules", "### Crew rules").trimEnd()}`;

/** Writes CREW into the regional manager's memory. */
function writeCrew(kit: Awaited<ReturnType<typeof coordinating>>["kit"], coordinatorId: Awaited<ReturnType<typeof coordinating>>["coordinatorId"]): void {
  const files = kit.memory.of(coordinatorId);
  const crewFile = memoryFileSchema.parse("CREW.md");
  assert.equal(files.write(crewFile, CREW, files.read(crewFile).text?.version ?? null).outcome, "saved");
}

/** A first message from its CREW.md section on, to its end. why not its last `##` section: CREW.md's own `##` headings stay as written. */
const crewPartOf = (prompt: string): string => prompt.slice(prompt.indexOf("## CREW.md: "));

/** A regional manager with one agent, both idle, so a doorbell starts the regional manager's turn. */
async function withAgent(options: Parameters<typeof coordinating>[0] = {}) {
  const { kit, threadId, coordinatorId } = await coordinating(options);
  const agentThreadId = (await startedAgent(kit, threadId, { title: "Add retries", brief: "Retry failed deliveries with backoff.", doneCriteria: CRITERIA })).agentThreadId;
  kit.thread(threadId).status = "idle";
  const doorbells = () => kit.doorbellsSent(threadId);
  const row = async () => {
    const issue = (await kit.rpc.board({ coordinatorId })).issues[0] ?? assert.fail("no row");
    return { ...issue, lane: laneOf(issue) };
  };
  /** The issue opened on the board. */
  const opened = () => kit.opened(coordinatorId, i1);
  const latest = () => kit.store.latestHandoff(coordinatorId, a1) ?? assert.fail("no handoff");
  /** The check of the agent's latest handoff. */
  const check = () => latest().check ?? assert.fail(`the handoff is ${latest().handoff.status}`);
  const verdict = (): Verdict => check().verdict;
  const verifier = (): string => {
    const current = verdict();
    return current.state === "running" ? current.verifierThreadId : assert.fail(`the verdict is ${current.state}`);
  };
  const settlement = () => {
    const current = verdict();
    return current.state === "returned" ? current.settlement : assert.fail(`the verdict is ${current.state}`);
  };
  /** The agent hands off as done on `headSha` and ends its turn. */
  async function handOff(headSha = HEAD): Promise<string> {
    const answer = textOf(await kit.call("agent_handoff", { ...DONE, headSha }, agentThreadId));
    await kit.idle(agentThreadId, "Handed off.");
    await settled();
    return answer;
  }
  /** The running verifier returns its verdict and ends its turn; returns issue_verdict's answer. */
  async function verdictReturned(report: typeof PASSES): Promise<string> {
    const verifierThreadId = verifier();
    const answer = textOf(await kit.call("issue_verdict", report, verifierThreadId));
    await kit.idle(verifierThreadId, "Verdict returned.");
    return answer;
  }
  return { kit, threadId, coordinatorId, agentThreadId, doorbells, row, opened, latest, check, verdict, verifier, settlement, handOff, verdictReturned };
}

test("a done handoff starts a hidden verifier as the agent's child, in its environment, on another provider, with no inherited choices", async () => {
  const { kit, threadId, agentThreadId, verifier, handOff } = await withAgent();
  assert.match(await handOff(), /Once this turn of yours ends, a verifier checks your commit/);
  const { spawnedWith, providerId, execution } = kit.thread(verifier());

  assert.equal(spawnedWith.visibility, "hidden");
  assert.equal(spawnedWith.parentThreadId, agentThreadId);
  assert.equal(spawnedWith.lifecycleOwnerThreadId, threadId);
  assert.equal(spawnedWith.parentNotifications, "off");
  assert.deepEqual(spawnedWith.environment, { type: "reuse", environmentId: kit.thread(agentThreadId).environmentId });
  assert.equal("executionInputSources" in spawnedWith, false);
  // why bb's record, not the request: bb drops what it doesn't count, and the agent runs on claude-code / opus.
  assert.deepEqual([providerId, execution?.model, execution?.permissionMode], ["codex", "gpt-default", "auto"]);
  assert.equal(kit.configurationFor(verifier(), {}).tools?.join(), "crew_memory_read,issue_verdict");
  assert.ok(kit.configurationFor(verifier(), {}).skills?.includes("verifying"));
});

test("a verifier's brief holds the claimed commit, the plugin's read of it, and every criterion numbered, and none of the agent's own report", async () => {
  const { kit, verifier, handOff } = await withAgent();
  await handOff();
  const prompt = kit.thread(verifier()).spawnedWith.prompt ?? assert.fail("no prompt");
  assert.match(prompt, new RegExp(`## The commit and the tree, as the plugin read them\n\nbb's git plugin read the agent's environment as it handed off: the claimed commit ${HEAD} checked out, on a clean working tree\. The plugin judges the commit and the tree itself`));
  assert.match(prompt, /1\. npm test passes\n2\. npm run lint prints no errors/);
  assert.doesNotMatch(prompt, /trust me|Retries land with backoff/);
});

test("a first failed verdict goes back to the agent as its verifier's message, with each failed criterion and its evidence, and the agent works again", async () => {
  const { kit, threadId, agentThreadId, doorbells, row, verifier, handOff } = await withAgent();
  await handOff();
  assert.deepEqual([(await row()).lane, (await row()).headline], ["verifying", "Verifying: Retries land with backoff"]);
  assert.deepEqual(doorbells(), [], "no doorbell before the verdict");
  const verifierThreadId = verifier();

  assert.match(textOf(await kit.call("issue_verdict", FAILS, verifierThreadId)), /^Verdict recorded: 1 of 2 criteria passed\./);
  await kit.idle(verifierThreadId, "Verdict returned.");
  const toAgent = kit.sent().filter((args) => args.threadId === agentThreadId);
  assert.equal(toAgent.length, 1);
  assert.deepEqual([toAgent[0]?.senderThreadId, toAgent[0]?.mode], [verifierThreadId, "queue-if-active"], "marked as the verifier's message, never the user's");
  const findings = kit.delivered(agentThreadId).at(-1) ?? assert.fail("nothing reached the agent");
  assert.match(findings, /^## Verifier findings: 1 of 2 done-criteria not met\n\nA verifier checked your done handoff at commit `0123456`/);
  assert.match(findings, /### 1\. npm test passes\n\n\*\*Failed\.\*\* What the run showed, then the verifier's evidence:\n\n```\nRan it\.\n\n\$ npm test\nnot ok 13 - backoff caps at 6000\n  expected: 6000\n  actual: 5000\n# fail 1\n```/);
  assert.doesNotMatch(findings, /npm run lint/, "a passed criterion is not sent back");
  assert.equal(kit.thread(agentThreadId).status, "active", "the agent works again");
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-progress", "Fixing its verifier's findings: Retries land with backoff"]);

  await handOff();
  assert.deepEqual([(await row()).lane, (await row()).headline], ["verifying", "Verifying: Retries land with backoff"]);
  assert.notEqual(verifier(), verifierThreadId, "a new verifier checks the new handoff");
  await kit.call("issue_verdict", PASSES, verifier());
  await settled();
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-review", "✓ Verified: Retries land with backoff"]);
  assert.deepEqual(doorbells(), [
    doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, failed verification, findings sent back to it (fix round 1)`, `WEB-1 "Add retries" (a1) handed off: done, verified`),
  ]);
  const catchUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(catchUp, /findings sent back to it\n\nAt [^\n]* as its automatic fix round 1\. Nothing to do yet/);
  assert.match(catchUp, /Failed verification: 1 of 2 criteria passed[\s\S]*1\. FAIL: npm test passes\n {3}Shows: Ran it\.\n {3}\$ npm test\n {3}not ok 13 - backoff caps at 6000/);
});

test("findings sent back wake the coordinating thread neither at once nor from the tick; the next update's doorbell and the catch-up list them", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, doorbells, verifier, handOff } = await withAgent();
  await handOff();
  await kit.call("issue_verdict", FAILS, verifier());
  await settled();
  assert.deepEqual(doorbells(), [], "no doorbell when they are sent");
  await kit.tick();
  await settled();
  assert.deepEqual(doorbells(), [], "none from the tick");
  assert.deepEqual(kit.store.unannounced(coordinatorId).map(({ event }) => event.kind), ["sent-back"], "it waits, unannounced");

  await kit.idle(agentThreadId, "Looking at it."); // the agent's fix turn ends without a handoff
  await settled();
  assert.deepEqual(doorbells(), [
    doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, failed verification, findings sent back to it (fix round 1)`, `WEB-1 "Add retries" (a1) ended its turn without a handoff`),
  ]);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /2 updates since your last catch-up[\s\S]*findings sent back to it[\s\S]*ended its turn without a handoff/);
});

test("a second failed verdict sends nothing to the agent, and the row waits under Needs you with ✗ for the coordinating thread", async () => {
  const { kit, threadId, agentThreadId, doorbells, row, handOff, verdictReturned } = await withAgent();
  await handOff();
  await verdictReturned(FAILS);
  await handOff();
  await verdictReturned(FAILS);

  assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 1, "only the first verdict went back");
  assert.deepEqual([(await row()).lane, (await row()).headline], ["needs-you", "✗ Failed verification after its fix round: Retries land with backoff"]);
  assert.match(doorbells().at(-1) ?? "", /- WEB-1 "Add retries" \(a1\) handed off: done, failed verification$/);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /It failed verification and is yours to decide: message the agent with agent_message, stop it with agent_stop and start a fresh agent on the issue with agent_start/);
});

test("the manager's errand after a second failed verdict reads In progress, Working, while the agent works, then the failure under Needs you again, nothing checked anew", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, row, handOff, verdictReturned } = await withAgent();
  await handOff();
  await verdictReturned(FAILS);
  await handOff();
  await verdictReturned(FAILS);
  const failed = ["needs-you", "✗ Failed verification after its fix round: Retries land with backoff"];
  assert.deepEqual([(await row()).lane, (await row()).headline], failed);
  const checks = kit.store.record(coordinatorId, issueIdSchema.parse("WEB-1")).length;

  assert.equal(textOf(await kit.call("agent_message", { agent: "a1", text: "What did the verifier find?" }, threadId)), "Sent to a1.");
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-progress", "Working"]);
  await kit.idle(agentThreadId, "It found the backoff caps at 5000, not 6000.");
  await settled();

  assert.deepEqual([(await row()).lane, (await row()).headline], failed);
  assert.equal(kit.store.record(coordinatorId, issueIdSchema.parse("WEB-1")).length, checks, "no new handoff or check");
});

test("a verdict on a superseded or stale handoff, or of a stopped agent, sends nothing to the agent and spends no round", async () => {
  const superseded = await withAgent();
  await superseded.handOff();
  const replaced = superseded.verifier();
  await superseded.kit.startTurn(superseded.agentThreadId);
  superseded.kit.commit(superseded.agentThreadId, NEXT_SHA);
  await superseded.handOff(NEXT_SHA);
  assert.ok(isRefusal(await superseded.kit.call("issue_verdict", FAILS, replaced)));

  const stale = await withAgent();
  await stale.handOff();
  await stale.kit.startTurn(stale.agentThreadId); // the user types to the agent before its verdict
  await stale.kit.call("issue_verdict", FAILS, stale.verifier());
  stale.kit.commit(stale.agentThreadId, NEXT_SHA); // and that turn changes the code
  await stale.kit.idle(stale.agentThreadId, "Did what the user asked.");

  const closed = await withAgent();
  await closed.handOff();
  await closed.kit.call("agent_stop", { agent: "a1" }, closed.threadId);
  await closed.kit.call("issue_verdict", FAILS, closed.verifier());
  await settled();

  for (const { kit, coordinatorId, agentThreadId } of [superseded, stale, closed]) {
    assert.deepEqual(kit.sent().filter((args) => args.threadId === agentThreadId), []);
    assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 0);
  }
  for (const { kit, coordinatorId, check } of [stale, closed]) {
    const checked = takeUnread(kit.store, coordinatorId, Date.now()).flatMap(({ event }) => (event.kind === "checked" ? [event] : []));
    assert.deepEqual(checked, [{ kind: "checked", issueId: i1, checkId: check().id, asked: null }], "the regional manager decides");
  }
});

test("until bb has taken the findings, the row says Verifying and the coordinating thread hears nothing; a verdict made again meanwhile is refused", async () => {
  const { kit, coordinatorId, agentThreadId, row, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  let take = () => {};
  kit.sends.pending = new Promise((resolve) => (take = resolve));
  assert.match(textOf(await kit.call("issue_verdict", FAILS, verifierThreadId)), /^Verdict recorded/);
  await kit.idle(verifierThreadId, "Verdict returned.");

  assert.deepEqual([(await row()).lane, kit.store.unannounced(coordinatorId)], ["verifying", []]);
  assert.ok(isRefusal(await kit.call("issue_verdict", FAILS, verifierThreadId)), "its findings go to the agent once");
  take();
  await settled();
  assert.equal(kit.delivered(agentThreadId).length, 1, "the findings, once");
  assert.deepEqual([(await row()).lane, kit.store.agent(coordinatorId, a1)?.fixRounds], ["in-progress", 1]);
});

/** Agent threads bb refuses a message to, with its answer. */
const REFUSED: ["archivedAt" | "deletedAt", string][] = [
  ["archivedAt", "HTTP 409: Thread is archived"],
  ["deletedAt", "HTTP 404: Thread not found"],
];

for (const [gone, answer] of REFUSED) {
  test(`findings bb refuses (${answer}) leave the failed verdict with the coordinating thread, spend no round, and the catch-up says bb refused them`, async () => {
    const { kit, threadId, coordinatorId, agentThreadId, doorbells, settlement, handOff, verdictReturned } = await withAgent();
    await handOff();
    let take = () => {};
    kit.sends.pending = new Promise((resolve) => (take = resolve));
    await verdictReturned(FAILS);
    kit.thread(agentThreadId)[gone] = Date.now(); // the user archives or deletes the agent's thread as the findings go
    take();
    kit.sends.pending = null;
    await settled();

    assert.deepEqual(kit.sent().filter((args) => args.threadId === agentThreadId), [], "bb took nothing");
    assert.deepEqual(settlement(), { kind: "checked", refused: answer, ci: { kind: "none" } });
    assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 0, "the round is given back");
    assert.deepEqual(doorbells(), [doorbellOf(`WEB-1 "Add retries" (a1) handed off: done, failed verification`)]);
    const catchUp = textOf(await kit.call("crew_catch_up", {}, threadId));
    assert.ok(
      catchUp.includes(`bb refused the verifier's findings when the plugin sent them to the agent as its automatic fix round, so the agent never got them and the round is not spent. bb answered: ${answer}. It failed verification and is yours to decide`),
      catchUp,
    );
  });
}

test("a done handoff that supersedes a verdict while its findings are on their way leaves them sent back and counted once", async () => {
  const { kit, coordinatorId, agentThreadId, check, verdict, handOff, verdictReturned } = await withAgent();
  await handOff();
  const first = check().id;
  let take = () => {};
  kit.sends.pending = new Promise((resolve) => (take = resolve));
  await verdictReturned(FAILS);

  await kit.startTurn(agentThreadId); // the user asks the agent for one more change while bb takes the findings
  // It waits for WEB-1's turn, which the findings hold until bb takes them.
  const handing = kit.call("agent_handoff", DONE, agentThreadId);
  await settled();
  assert.equal(check().id, first, "the newer handoff is stored once the findings are through");
  await kit.idle(agentThreadId, "Handed off.");
  take();
  kit.sends.pending = null;
  await handing;
  await settled();
  assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 1, "the findings, once");
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 1);
  assert.deepEqual(kit.store.unannounced(coordinatorId).map(({ event }) => event), [{ kind: "sent-back", issueId: i1, agentId: a1, checkId: first, round: 1 }]);

  await kit.tick();
  assert.equal(kit.store.unannounced(coordinatorId).length, 1, "the tick settles nothing again");
  assert.deepEqual([verdict().state, kit.thread(agentThreadId).status], ["queued", "active"], "the findings started a1's next turn, and the newer handoff's verifier waits for it");
  await kit.idle(agentThreadId, "Read the findings.");
  await verdictReturned(FAILS);
  assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 1, "nothing more goes back");
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 1);
});

/** The doorbell line of a failed verdict whose findings a crash left in doubt. */
const MAYBE_SENT = `WEB-1 "Add retries" (a1) handed off: done, failed verification, findings may or may not have reached it`;

/** Sends that fail without proving bb refused the findings: they may or may not have reached the agent. */
const UNPROVEN: [string, Omit<SendFailure, "threadId">][] = [
  ["bb took them, then the call timed out", { error: Object.assign(new Error("BB request timed out after 75 seconds."), { name: "BbRequestTimeoutError" }), taken: true }],
  ["the connection dropped", { error: new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }), taken: true }],
  ["an error with no status", { error: new Error("socket hang up"), taken: false }],
  ["bb failed after taking them", { error: bbHttpError(500, "internal_error", "Internal Server Error"), taken: true }],
];

for (const [how, failure] of UNPROVEN) {
  test(`a send that fails without bb refusing the findings (${how}) keeps the round spent, wakes the coordinating thread, and is never sent again`, async () => {
    const { kit, threadId, coordinatorId, agentThreadId, doorbells, settlement, handOff, verdictReturned } = await withAgent();
    await handOff();
    kit.sends.failure = { threadId: agentThreadId, ...failure };
    await verdictReturned(FAILS);
    kit.sends.failure = null;

    assert.equal(kit.delivered(agentThreadId).length, failure.taken ? 1 : 0, failure.taken ? "bb took the findings" : "bb never had them");
    assert.deepEqual(settlement(), { kind: "maybe-sent-back", round: 1, ci: { kind: "none" } });
    assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 1, "the round stays spent");
    assert.deepEqual(doorbells(), [doorbellOf(MAYBE_SENT)], "the regional manager is woken");
    assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /nothing bb keeps shows whether they arrived: they may or may not have\. Read the issue with issue_read before you message the agent/);

    await kit.tick();
    await settled();
    assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, failure.taken ? 1 : 0, "not sent again");
    assert.deepEqual(kit.store.unannounced(coordinatorId), [], "settled once");
  });
}

test("a crash before the findings leave, then an unrelated turn in the agent's thread: the tick hands the verdict to the coordinating thread, never as sent back", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, doorbells, latest, settlement, handOff, verdictReturned } = await withAgent();
  await handOff();
  kit.sends.pending = new Promise(() => {}); // the plugin dies before bb has the findings
  await verdictReturned(FAILS);
  assert.deepEqual([kit.sent().filter((args) => args.threadId === agentThreadId).length, kit.store.agent(coordinatorId, a1)?.fixRounds], [0, 1], "the round is claimed before they leave");

  kit.sends.pending = null;
  kit.reload();
  await kit.startTurn(agentThreadId); // the user asks the agent something before the tick
  await kit.tick();
  await settled();
  assert.deepEqual(kit.sent().filter((args) => args.threadId === agentThreadId), [], "nothing is sent on a guess");
  assert.deepEqual(settlement(), { kind: "maybe-sent-back", round: 1, ci: { kind: "none" } });
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 1, "the claim is kept");
  assert.deepEqual(doorbells(), [doorbellOf(MAYBE_SENT)], "the regional manager is woken");
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /nothing bb keeps shows whether they arrived: they may or may not have\. Read the issue with issue_read before you message the agent/);
  assert.deepEqual(takeUnread(kit.store, coordinatorId, Date.now()), [], "told once");
  await kit.tick();
  await settled();
  assert.deepEqual([kit.sent().filter((args) => args.threadId === agentThreadId).length, kit.store.unannounced(coordinatorId)], [0, []], "settled once");
  assert.equal(latest().handoff.status, "done");
});

test("findings bb queued before a crash are not sent again by the next tick", async () => {
  const { kit, coordinatorId, agentThreadId, doorbells, settlement, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  await kit.call("issue_verdict", FAILS, verifierThreadId);
  kit.thread(agentThreadId).status = "starting"; // a turn someone started in a1's thread, which bb lists no event of yet, so bb queues the findings
  kit.sends.unanswered = true;
  await kit.idle(verifierThreadId, "Verdict returned.");
  assert.deepEqual([kit.queued(agentThreadId).length, kit.delivered(agentThreadId).length, kit.store.unannounced(coordinatorId)], [1, 0, []], "bb holds them; nobody is told yet");

  kit.sends.unanswered = false;
  kit.reload();
  await kit.tick();
  await settled();
  assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 1, "not sent twice");
  assert.deepEqual(settlement(), { kind: "maybe-sent-back", round: 1, ci: { kind: "none" } });
  assert.deepEqual(doorbells(), [doorbellOf(MAYBE_SENT)]);

  await kit.dispatch(kit.queued(agentThreadId)[0] ?? assert.fail("nothing queued"));
  await kit.tick();
  await settled();
  assert.deepEqual([kit.delivered(agentThreadId).length, kit.sent().filter((args) => args.threadId === agentThreadId).length], [1, 1], "the agent gets them once");
});

test("findings bb delivered before a crash are not sent again by the next tick", async () => {
  const { kit, coordinatorId, agentThreadId, doorbells, settlement, handOff, verdictReturned } = await withAgent();
  await handOff();
  kit.sends.unanswered = true;
  await verdictReturned(FAILS);
  assert.equal(kit.delivered(agentThreadId).length, 1, "bb took the findings");

  kit.sends.unanswered = false;
  kit.reload();
  await kit.tick();
  await settled();
  assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 1, "not sent twice");
  assert.deepEqual(settlement(), { kind: "maybe-sent-back", round: 1, ci: { kind: "none" } });
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 1);
  assert.deepEqual(doorbells(), [doorbellOf(MAYBE_SENT)]);
});

test("a failed verdict returned after its agent's thread was deleted, before the plugin heard, goes to the regional manager at once, sending nothing", async () => {
  const { kit, coordinatorId, agentThreadId, settlement, verifier, handOff } = await withAgent();
  await handOff();
  kit.thread(agentThreadId).deletedAt = Date.now();
  const attempts = kit.sendAttempts().length;
  await kit.call("issue_verdict", FAILS, verifier());
  await settled();

  assert.deepEqual(settlement(), { kind: "checked", refused: null, ci: { kind: "none" } });
  assert.ok(!kit.sendAttempts().slice(attempts).includes(agentThreadId), "no findings sent to the deleted thread");
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 0);
  assert.deepEqual(kit.warnings(), []);
});

test("an agent turn that starts after the verifier's model is looked up, before the decision, holds the findings until it ends; one that changed the code sends them to the manager", async () => {
  const { kit, coordinatorId, agentThreadId, check, verifier, handOff } = await withAgent();
  await handOff();
  let answers = 0;
  // why the first: issue_verdict looks up only the verifier's model; the agent's is the one stored as it handed off.
  kit.modelLookups.answered = () => {
    if (++answers === 1) void kit.startTurn(agentThreadId);
  };
  await kit.call("issue_verdict", FAILS, verifier());
  await settled();
  assert.equal(answers, 1);
  assert.deepEqual([kit.sent().filter((args) => args.threadId === agentThreadId), takeUnread(kit.store, coordinatorId, Date.now())], [[], []], "nothing goes anywhere while the turn runs");

  kit.commit(agentThreadId, NEXT_SHA);
  await kit.idle(agentThreadId, "Did something else.");
  await settled();
  assert.deepEqual(kit.sent().filter((args) => args.threadId === agentThreadId), []);
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 0);
  assert.deepEqual(
    takeUnread(kit.store, coordinatorId, Date.now()).flatMap(({ event }) => (event.kind === "checked" ? [event] : [])),
    [{ kind: "checked", issueId: i1, checkId: check().id, asked: null }],
  );
});

test("a failed verdict returned while the agent's later turn runs settles nothing; once that turn ends with its code unchanged, its findings go back as the fix round", async () => {
  const { kit, coordinatorId, agentThreadId, row, settlement, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  await kit.startTurn(agentThreadId); // the user asks the agent something while its verifier works
  await kit.call("issue_verdict", FAILS, verifierThreadId);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await kit.tick();
  await settled();

  assert.equal(settlement().kind, "pending", "it waits for the agent's turn to be judged");
  assert.deepEqual(kit.sent().filter((args) => args.threadId === agentThreadId), [], "nothing sent to the agent yet");
  assert.deepEqual(kit.store.unannounced(coordinatorId), [], "nothing settled to the manager");
  assert.equal((await row()).lane, "in-progress", "the agent at work");

  await kit.idle(agentThreadId, "Answered the user.");
  await settled();
  assert.equal(settlement().kind, "sent-back");
  assert.match(kit.delivered(agentThreadId).at(-1) ?? "", /^## Verifier findings: 1 of 2 done-criteria not met/);
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 1);
});

test("after its findings went back, a turn that ends with no new handoff ends the done handoff and tells the manager, whatever its code", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, row, settlement, handOff, verdictReturned } = await withAgent();
  await handOff();
  await verdictReturned(FAILS);
  assert.equal(settlement().kind, "sent-back");

  await kit.idle(agentThreadId, "I read the findings and changed nothing.");
  await settled();
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-progress", "Its turn ended without a handoff"]);
  assert.deepEqual(
    kit.store.unread(coordinatorId).filter(({ event }) => event.kind === "idle-without-handoff").map(({ event }) => event.kind === "idle-without-handoff" && event.voided),
    ["its verifier's findings went back to it, and it ended a turn without handing off again"],
  );
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Its done handoff no longer stands: its verifier's findings went back to it, and it ended a turn without handing off again\./);
});

test("a failed verdict with no fix round left waits for the agent's unjudged turn before it reaches the manager, then settles checked", async () => {
  const { kit, coordinatorId, agentThreadId, settlement, verifier, handOff, verdictReturned } = await withAgent();
  await handOff();
  await verdictReturned(FAILS);
  assert.equal(settlement().kind, "sent-back", "its one fix round");
  kit.commit(agentThreadId, NEXT_SHA);
  await kit.call("agent_handoff", { ...DONE, headSha: NEXT_SHA }, agentThreadId);
  await kit.idle(agentThreadId, "Fixed.");
  await settled();
  const second = verifier();

  await kit.startTurn(agentThreadId); // the user asks a1 a read-only question
  await kit.call("issue_verdict", FAILS, second);
  await kit.idle(second, "Verdict returned.");
  await kit.tick();
  await settled();
  const checked = () => kit.store.unread(coordinatorId).filter(({ event }) => event.kind === "checked");
  assert.deepEqual([settlement().kind, checked()], ["pending", []], "nothing settles while a1's turn is unjudged");

  await kit.idle(agentThreadId, "Answered.");
  await settled();
  assert.deepEqual([settlement().kind, checked().length, kit.store.agent(coordinatorId, a1)?.fixRounds], ["checked", 1, 1]);
});

test("while the end of the agent's later turn is being judged, no reviewer or verifier starts and no reminder is sent; once judged unchanged they go on", async () => {
  const { kit, agentThreadId, check, verifier } = await withAgent({ turnWaitMs: 60_000 });
  await kit.call("agent_handoff", DONE, agentThreadId);
  await kit.startTurn(agentThreadId); // a message reaches the agent before its turn's end was heard
  kit.git.holding = true;
  const judged = kit.idle(agentThreadId, "Answered.");
  await settled();
  await kit.tick();
  assert.deepEqual([check().review.state, check().verdict.state], ["queued", "queued"], "no reviewer while the judgment is open");

  kit.git.holding = false;
  for (const release of kit.git.held.splice(0)) release();
  await judged;
  await settled();
  await kit.tick();
  assert.equal(check().verdict.state, "running", "its review, then its verifier, once judged");

  const verifierThreadId = verifier();
  const reminders = () => kit.delivered(verifierThreadId).filter((text) => text.startsWith("Your turn ended and no verdict was recorded")).length;
  await kit.startTurn(agentThreadId); // someone wakes the agent while its verifier works
  await kit.idle(verifierThreadId, "Still thinking."); // the verifier stops without a verdict
  kit.git.holding = true;
  const judgedAgain = kit.idle(agentThreadId, "Answered again.");
  await settled();
  await kit.tick();
  assert.equal(reminders(), 0, "no reminder while the judgment is open");

  kit.git.holding = false;
  for (const release of kit.git.held.splice(0)) release();
  await judgedAgain;
  await settled();
  assert.equal(reminders(), 1, "reminded once judged");
});

test("a verdict that passes every criterion is In review with ✓ and the models bb ran the verifier on", async () => {
  const { kit, doorbells, row, verdict, verifier, handOff } = await withAgent();
  await handOff();
  await kit.call("issue_verdict", PASSES, verifier());
  await settled();

  const passed = await row();
  assert.deepEqual([passed.lane, passed.headline], ["in-review", "✓ Verified: Retries land with backoff"]);
  const returned = verdict();
  assert.ok(returned.state === "returned");
  assert.deepEqual([returned.model, returned.sameModel], [{ providerId: "codex", model: "gpt-default" }, false]);
  assert.deepEqual(
    returned.criteria.map((check) => [check.criterion, check.result]),
    CRITERIA.map((criterion) => [criterion, "pass"]),
  );
  assert.match(doorbells()[0] ?? "", /handed off: done, verified$/);
});

test("an issue opened on the board reads what it is about, its brief, its criteria and each handoff with its verdict, names no model, and an issue it hasn't is refused", async () => {
  const { kit, coordinatorId, agentThreadId, opened, verifier, handOff, verdictReturned } = await withAgent();
  await handOff();
  // why its turn ends: the findings go back to a1 before its next handoff, as they do once a verifier stops.
  await verdictReturned(FAILS);
  await handOff();
  await kit.call("issue_verdict", PASSES, verifier());
  await settled();

  const { feed, rounds } = await opened();
  assert.deepEqual([feed.description, feed.brief, feed.doneCriteria, feed.agents], ["Failed webhook deliveries are lost.", "Retry failed deliveries with backoff.", CRITERIA, [{ id: "a1", threadId: agentThreadId, providerId: "claude-code", ended: null }]]);
  assert.deepEqual(
    rounds.map(({ round, body }) => [round.number, round.by, round.verdict?.criteria.map(({ result }) => result), body.handoff?.did, body.verdict?.state === "returned" && body.verdict.criteria.map((check) => check.result)]),
    [
      [1, { kind: "agent", agentId: "a1", status: "done", summary: "Retries land with backoff" }, ["fail", "pass"], DONE.did, ["fail", "pass"]],
      [2, { kind: "agent", agentId: "a1", status: "done", summary: "Retries land with backoff" }, ["pass", "pass"], DONE.did, ["pass", "pass"]],
    ],
  );
  const sent = JSON.stringify({ feed, rounds });
  for (const unshown of ["gpt-default", "codex"]) assert.ok(!sent.includes(unshown), `the feed and its rounds carry no ${unshown}`);

  await assert.rejects(async () => kit.rpc.issueFeed({ coordinatorId, issueId: issueIdSchema.parse("WEB-9") }), { code: "not_found", message: "This regional manager has no issue WEB-9." });
});

test("an issue opened on the board sends of each verdict only what the board shows: no checkout before it returns, no nudge, no fix round, no CI while its findings go back", async () => {
  const { kit, coordinatorId, agentThreadId, opened, verifier } = await withAgent();
  const shown = async () => (await opened()).rounds.at(-1)?.body.verdict ?? assert.fail("no verdict");
  // As if the plugin reloaded between storing the handoff and starting its verifier: it waits, queued.
  const turnSeq = kit.thread(agentThreadId).turns.at(-1) ?? assert.fail("no turn");
  const { headSha, ...report } = DONE;
  const handoff = { id: handoffIdSchema.parse("0b0e8f3e-8b2a-4c5f-9d0e-2f6a1c3b4d5e"), coordinatorId, issueId: i1, agentId: a1, at: Date.now(), turnSeq, ...report, status: "done" as const };
  kit.inbox.handoff({ ...handoff, delivery: { kind: "commit", headSha, prUrl: null } }, { kind: "read", branch: null, checkout: { headSha: HEAD, changedFiles: [], changedFileCount: 0 } }, null);
  assert.deepEqual(await shown(), { state: "queued" });

  kit.thread(agentThreadId).status = "idle"; // its turn ended while no plugin heard it
  await kit.tick();
  assert.deepEqual(await shown(), { state: "running", verifierThreadId: verifier() });

  // Its findings on their way back to the agent: bb holds the send.
  let take = () => {};
  kit.sends.pending = new Promise((resolve) => (take = resolve));
  const verifierThreadId = verifier();
  await kit.call("issue_verdict", FAILS, verifierThreadId);
  await kit.idle(verifierThreadId, "Verdict returned.");
  /** The returned verdict as the board is shown it, settled as `settlement`. */
  const failed = (settlement: object) => ({
    state: "returned",
    verifierThreadId,
    headSha: HEAD,
    checkout: { headSha: HEAD, changedFiles: [], changedFileCount: 0 },
    criteria: FAILS.criteria.map(({ criterion, result, shows, evidence }) => ({ criterion: CRITERIA[criterion - 1], result, shows, evidence })),
    findings: [],
    blocking: [],
    sameModel: false,
    attachments: [],
    settlement,
  });
  assert.deepEqual(await shown(), failed({ kind: "sending-back" }));

  take();
  await settled();
  assert.deepEqual(await shown(), failed({ kind: "sent-back", ci: { kind: "none" } }));
});

// QA-03: a Claude Code verifier's per-command sandbox showed a boat sandbox's home dotfiles as
// untracked, and its own "the tree is clean" check failed clean work and spent the fix round.
test("an agent bb reads at the claimed commit on a clean tree is judged on its criteria alone, and its verifier is never asked to check the commit or the tree", async () => {
  const { kit, coordinatorId, agentThreadId, row, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  const skill = readFileSync(join(import.meta.dirname, "..", "..", "..", "skills", "verifying", "SKILL.md"), "utf8");
  const asked = [kit.thread(verifierThreadId).spawnedWith.prompt, kit.configurationFor(verifierThreadId, {}).instructions, skill].join("\n");
  assert.doesNotMatch(asked, /git status|rev-parse|porcelain/, "nothing tells the verifier to run git to check the commit or the tree");
  const parameters = kit.tools().find((tool) => tool.name === "issue_verdict")?.parameters ?? assert.fail("no issue_verdict");
  assert.equal(JSON.stringify(z.toJSONSchema(parameters)).includes("headSha"), false, "issue_verdict asks for no commit");

  await kit.call("issue_verdict", PASSES, verifierThreadId);
  await settled();
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-review", "✓ Verified: Retries land with backoff"]);
  assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 0, "nothing went back to the agent");
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 0);
});

test("a tree bb reads with changes fails the verdict with bb's evidence, whatever the criteria say, and goes back to the agent as its fix round", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, row, verifier, handOff, verdictReturned } = await withAgent();
  kit.git.changedFiles.set(kit.thread(agentThreadId).environmentId ?? assert.fail("no environment"), 2);
  await handOff();
  const prompt = kit.thread(verifier()).spawnedWith.prompt ?? assert.fail("no prompt");
  assert.match(prompt, /the working tree had 2 changed files: \?\? scratch-1\.txt, \?\? scratch-2\.txt\. The plugin judges[^\n]*This already fails the verdict, whatever you find; check every criterion anyway/);

  await verdictReturned(PASSES);
  const findings = kit.delivered(agentThreadId).at(-1) ?? assert.fail("nothing reached the agent");
  assert.match(findings, /^## Verifier findings: not the claimed commit on a clean tree, though every done-criterion passed\n/);
  assert.match(findings, /### The commit and the tree\n\nbb's git plugin read the agent's environment as it handed off: the working tree had 2 changed files: \?\? scratch-1\.txt, \?\? scratch-2\.txt\. Commit what belongs/);
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-progress", "Fixing its verifier's findings: Retries land with backoff"], "the agent works again, on its one fix round");
  assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 1);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Failed verification: not the claimed commit on a clean tree\. 2 of 2 criteria passed[^\n]*bb's git plugin read the agent's environment as it handed off: the working tree had 2 changed files/);

  // The fix round works as before: the agent cleans up and hands off again, and a clean pass is verified.
  kit.git.changedFiles.clear();
  await handOff();
  await kit.call("issue_verdict", PASSES, verifier());
  await settled();
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-review", "✓ Verified: Retries land with backoff"]);
});

test("a commit bb reads other than the claimed one fails the verdict with bb's evidence; failing again after the fix round goes to the coordinating thread", async () => {
  const { kit, agentThreadId, doorbells, row, opened, handOff, verifier, verdictReturned } = await withAgent();
  kit.git.heads.set(kit.thread(agentThreadId).environmentId ?? assert.fail("no environment"), "f".repeat(40));
  await handOff();
  await verdictReturned(PASSES);
  assert.match(kit.delivered(agentThreadId).at(-1) ?? "", new RegExp(`HEAD was f{40}, not the claimed ${HEAD}\\.`));

  await handOff();
  const verifierThreadId = verifier();
  await verdictReturned(PASSES);
  assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 1, "only the first verdict went back");
  assert.deepEqual([(await row()).lane, (await row()).headline], ["needs-you", "✗ Not the claimed commit on a clean tree after its fix round: Retries land with backoff"]);
  assert.match(doorbells().at(-1) ?? "", /- WEB-1 "Add retries" \(a1\) handed off: done, failed verification, not the claimed commit on a clean tree$/, "the doorbell names what failed it");
  assert.deepEqual(
    (await opened()).rounds.at(-1)?.body.verdict,
    {
      state: "returned",
      verifierThreadId,
      headSha: HEAD,
      checkout: { headSha: "f".repeat(40), changedFiles: [], changedFileCount: 0 },
      criteria: PASSES.criteria.map(({ criterion, result, shows, evidence }) => ({ criterion: CRITERIA[criterion - 1], result, shows, evidence })),
      findings: [],
      blocking: [],
      sameModel: false,
      attachments: [],
      settlement: { kind: "checked", ci: { kind: "none" } },
    },
    "the board has bb's read to show",
  );
});

test("a checkout bb's git plugin can't read is Couldn't verify at once: no verifier, nothing sent to the agent, no fix round spent", async () => {
  const cases: [string, (kit: Awaited<ReturnType<typeof withAgent>>["kit"], environmentId: string) => void, RegExp][] = [
    ["its machine offline", (kit, id) => kit.git.offline.add(id), /\(The environment's machine is offline\)/],
    ["not a git repository", (kit, id) => kit.git.nonGit.add(id), /\(the environment is not a git repository\)/],
    ["an answer the plugin can't read", (kit, id) => kit.git.newer.set(id, { outcome: "rebasing" }), /\(bb's git plugin answered "rebasing" in a shape this plugin can't read\)/],
    ["no commit named", (kit, id) => kit.git.newer.set(id, { outcome: "available", workspace: { checkout: { kind: "unborn", branchName: "main" }, workingTree: { fileCount: 0, files: [] } } }), /\(it named no commit checked out\)/],
  ];
  for (const [name, unreadable, reason] of cases) {
    const { kit, threadId, coordinatorId, agentThreadId, doorbells, row, verdict, handOff } = await withAgent();
    unreadable(kit, kit.thread(agentThreadId).environmentId ?? assert.fail("no environment"));
    const spawned = kit.spawned();
    assert.match(await handOff(), /marked couldn't verify: bb's git plugin couldn't read the agent's commit and working tree/, name);

    const current = verdict();
    assert.ok(current.state === "could-not-run", name);
    assert.match(current.reason, reason, name);
    assert.equal(kit.spawned(), spawned, `${name}: no verifier`);
    await kit.tick();
    await settled();
    assert.equal(kit.sent().filter((args) => args.threadId === agentThreadId).length, 0, `${name}: nothing went back to the agent`);
    assert.equal(kit.store.agent(coordinatorId, a1)?.fixRounds, 0, `${name}: no fix round spent`);
    assert.deepEqual([(await row()).lane, (await row()).headline], ["needs-you", `Couldn't verify, as ${current.reason}: Retries land with backoff`], name);
    assert.match(doorbells().at(-1) ?? "", /handed off: done, could not be verified$/, name);
    assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Couldn't verify: bb's git plugin couldn't read the agent's commit and working tree as it handed off/, name);
  }
});

test("issue_verdict refuses a caller that is not this handoff's verifier, and a skipped, repeated or unknown criterion", async () => {
  const { kit, threadId, agentThreadId, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const [first, second] = PASSES.criteria;
  const refusals: [string, unknown, RegExp][] = [
    [threadId, PASSES, /only a verifier thread/],
    [agentThreadId, PASSES, /only a verifier thread/],
    [verifier(), { ...PASSES, criteria: [first] }, /missing 2 of 1 to 2/],
    [verifier(), { ...PASSES, criteria: [first, first, second] }, /1 appears more than once/],
    [verifier(), { ...PASSES, criteria: [first, second, { ...second, criterion: 3 }] }, /only 2 done-criteria; 3 is not one/],
  ];
  for (const [caller, input, reason] of refusals) {
    const result = await kit.call("issue_verdict", input, caller);
    assert.ok(isRefusal(result), String(reason));
    assert.match(textOf(result), reason);
  }
  assert.equal(verdict().state, "running");
});

test("a second verdict from the same verifier is refused, and the first stands", async () => {
  const { kit, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  await kit.call("issue_verdict", FAILS, verifierThreadId);
  const result = await kit.call("issue_verdict", PASSES, verifierThreadId);
  assert.ok(isRefusal(result));
  assert.match(textOf(result), /no longer waits for your verdict/);
  const stands = verdict();
  assert.deepEqual(stands.state === "returned" && stands.criteria.map((check) => check.result), ["fail", "pass"]);
});

test("with the switch off a done handoff starts no verifier and reads Unverified; switching it back on leaves that row alone", async () => {
  const { kit, coordinatorId, doorbells, row, verdict, handOff } = await withAgent({ verify: false });
  const spawned = kit.spawned();
  assert.match(await handOff(), /marked unverified: verification is off/);
  assert.equal(kit.spawned(), spawned, "no verifier");
  assert.deepEqual(verdict(), { state: "waived" });
  assert.deepEqual([(await row()).lane, (await row()).headline], ["in-review", "Unverified: Retries land with backoff"]);
  assert.match(doorbells()[0] ?? "", /handed off: done, unverified$/);

  await kit.rpc.setVerify({ coordinatorId, verify: true });
  await kit.tick();
  await settled();
  assert.equal(kit.spawned(), spawned, "turning it on checks no earlier handoff");
  assert.deepEqual([(await row()).lane, (await row()).headline, verdict()], ["in-review", "Unverified: Retries land with backoff", { state: "waived" }]);
  assert.match(doorbells().at(-1) ?? "", /The user turned verification of done handoffs on$/);
  assert.deepEqual((await kit.rpc.board({ coordinatorId })).verify, true);
});

test("the switch applies to handoffs made after it, and setting it to what it is records nothing", async () => {
  const { kit, coordinatorId, agentThreadId, verdict, handOff } = await withAgent();
  await kit.rpc.setVerify({ coordinatorId, verify: true });
  assert.deepEqual(kit.store.unannounced(coordinatorId), []);

  await kit.rpc.setVerify({ coordinatorId, verify: false });
  assert.equal((await kit.rpc.board({ coordinatorId })).verify, false);
  await handOff();
  assert.deepEqual(verdict(), { state: "waived" });

  await kit.rpc.setVerify({ coordinatorId, verify: true });
  await kit.startTurn(agentThreadId);
  await handOff();
  assert.equal(verdict().state, "running");
});

test("a verdict whose verifier never started is started by the next tick", async () => {
  const { kit, coordinatorId, agentThreadId, verdict } = await withAgent();
  // As if the plugin reloaded between storing the handoff and starting its verifier.
  const id = handoffIdSchema.parse("0b0e8f3e-8b2a-4c5f-9d0e-2f6a1c3b4d5e");
  const turnSeq = kit.thread(agentThreadId).turns.at(-1) ?? assert.fail("no turn");
  const checkout = { headSha: HEAD, changedFiles: [], changedFileCount: 0 };
  const { headSha, ...report } = DONE;
  kit.inbox.handoff({ id, coordinatorId, issueId: i1, agentId: a1, at: Date.now(), turnSeq, ...report, status: "done", delivery: { kind: "commit", headSha, prUrl: null } }, { kind: "read", branch: null, checkout }, null);
  const spawned = kit.spawned();
  assert.deepEqual(verdict(), { state: "queued", checkout });

  kit.thread(agentThreadId).status = "idle"; // its turn ended while no plugin heard it
  await kit.tick();
  assert.equal(kit.spawned(), spawned + 2, "its reviewer, then its verifier");
  const started = verdict();
  assert.equal(started.state, "running");
  assert.equal(kit.thread(started.state === "running" ? started.verifierThreadId : "").spawnedWith.parentThreadId, agentThreadId);
  await kit.tick();
  assert.equal(kit.spawned(), spawned + 2, "a running verifier is not started again");
});

test("a verifier that goes idle without a verdict is nudged once, then the row reads Couldn't verify under Needs you", async () => {
  const { kit, doorbells, row, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  await kit.tick();
  assert.deepEqual(kit.delivered(verifierThreadId), [], "a verifier still working is left alone");

  await kit.idle(verifierThreadId, "All good.");
  await kit.tick();
  assert.match(kit.delivered(verifierThreadId).join(), /no verdict was recorded/);
  assert.equal(verdict().state, "running");
  await kit.tick();
  assert.equal(kit.delivered(verifierThreadId).length, 1, "nudged once, while it works on the nudge");

  await kit.idle(verifierThreadId, "Still all good.");
  await kit.tick();
  await settled();
  assert.deepEqual(verdict(), { state: "could-not-run", at: kit.clock.now, verifierThreadId, reason: "its verifier stopped without a verdict twice, the second time after a reminder" });
  assert.deepEqual([(await row()).lane, (await row()).headline], ["needs-you", "Couldn't verify, as its verifier stopped without a verdict twice, the second time after a reminder: Retries land with backoff"]);
  assert.match(doorbells()[0] ?? "", /handed off: done, could not be verified$/);
  assert.ok(isRefusal(await kit.call("issue_verdict", PASSES, verifierThreadId)), "a verdict after giving up is refused");
});

test("a verifier whose sandbox was removed before its verdict reads Couldn't verify at the next tick, with no reminder sent", async () => {
  const { kit, doorbells, row, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  // As bb leaves it when the machine is removed: the environment destroyed, the verifier's start failed.
  kit.environments.destroyed.add(kit.environment(verifierThreadId));
  kit.thread(verifierThreadId).status = "error";
  await kit.tick();
  await settled();
  assert.deepEqual(verdict(), {
    state: "could-not-run",
    at: kit.clock.now,
    verifierThreadId,
    reason: "its environment was removed (a sandbox removed or reaped) before its verifier returned a verdict",
  });
  assert.deepEqual(kit.delivered(verifierThreadId), [], "no reminder to a thread that can't run");
  assert.deepEqual([(await row()).lane, (await row()).headline], ["needs-you", "Couldn't verify, as its environment was removed (a sandbox removed or reaped) before its verifier returned a verdict: Retries land with backoff"]);
  assert.match(doorbells()[0] ?? "", /handed off: done, could not be verified$/);
});

const RECONNECT: InteractionPayload = { kind: "provider-codex/mcp-elicitation", title: "Reconnect GitHub on ChatGPT", data: null };
const QUESTION: InteractionPayload = {
  kind: "user_question",
  questions: [{ id: "q1", prompt: "Is HELLO.md the right file name?", shortLabel: "File name", multiSelect: false, options: [{ value: "yes", label: "Yes" }], allowFreeText: true, required: true }],
};
const PUSH: InteractionPayload = {
  kind: "approval",
  availableDecisions: ["allow_once", "deny"],
  reason: "It pushes the branch",
  subject: { kind: "command", command: "git push", cwd: null, itemId: "item_1", actions: [], sessionGrant: null },
};

test("a verifier's MCP sign-in, question or approval is declined at once, its check runs on, and its verdict names what it was declined", async () => {
  const { kit, doorbells, opened, verdict, verifier, handOff, verdictReturned } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  for (const payload of [RECONNECT, QUESTION, PUSH]) {
    await kit.ask(verifierThreadId, payload);
    await settled();
  }

  assert.deepEqual(
    kit.askAnswers.answered.map(({ threadId, how }) => [threadId, how]),
    [
      [verifierThreadId, "decline"],
      [verifierThreadId, "answer"],
      [verifierThreadId, "deny"],
    ],
    "the sign-in declined, the question answered, the approval denied, each as it was raised",
  );
  assert.match(kit.askAnswers.answered[1]?.freeText ?? "", /^Nobody answers a verifier: go on without an answer/);
  assert.equal(kit.thread(verifierThreadId).hasPendingInteraction, false, "nothing holds the verifier's turn");
  assert.equal(verdict().state, "running");
  assert.deepEqual(doorbells(), [], "its manager hears of it with the verdict");

  await verdictReturned(PASSES);
  await settled();
  const shown = (await opened()).rounds.at(-1)?.body.verdict;
  assert.ok(shown?.state === "returned");
  assert.deepEqual(shown.findings.slice(0, 3), [
    { severity: 'nit', title: 'The verifier asked a person something, and the plugin declined it', detail: 'The verifier asked a person "Reconnect GitHub on ChatGPT"; nobody answers a verifier, so the plugin declined it, and the verifier went on without it.' },
    { severity: 'nit', title: 'The verifier asked a person something, and the plugin declined it', detail: 'The verifier asked a person "Is HELLO.md the right file name?"; nobody answers a verifier, so the plugin declined it, and the verifier went on without it.' },
    { severity: 'nit', title: 'The verifier asked a person something, and the plugin declined it', detail: 'The verifier asked a person "Asks to approve the command `git push`: It pushes the branch"; nobody answers a verifier, so the plugin declined it, and the verifier went on without it.' },
  ]);
  assert.match(doorbells().at(-1) ?? "", /handed off: done, verified$/);
});

test("a verifier's ask bb won't let the plugin decline ends its check Couldn't verify, naming the ask, stops the verifier, and wakes its manager", async () => {
  const { kit, threadId, doorbells, row, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  kit.askAnswers.refusal = new Error("bb is restarting");
  await kit.ask(verifierThreadId, RECONNECT);
  await settled();

  const reason = 'its verifier asked a person "Reconnect GitHub on ChatGPT", and bb refused the plugin\'s decline: bb is restarting';
  assert.deepEqual(verdict(), { state: "could-not-run", at: kit.clock.now, verifierThreadId, reason });
  assert.equal(kit.thread(verifierThreadId).status, "idle", "the verifier no longer holds the agent's environment");
  assert.deepEqual([(await row()).lane, (await row()).headline], ["needs-you", `Couldn't verify, as ${reason}: Retries land with backoff`]);
  await kit.tick();
  await settled();
  assert.match(doorbells().at(-1) ?? "", /handed off: done, could not be verified$/);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Couldn't verify: its verifier asked a person "Reconnect GitHub on ChatGPT"/);
});

test("a verifier silent for 30 minutes ends its check Couldn't verify with that reason, is stopped, and wakes its manager; 29 minutes is not enough", async () => {
  const { kit, threadId, doorbells, row, opened, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  kit.clock.now += 29 * 60_000;
  await kit.tick();
  await settled();
  assert.equal(verdict().state, "running", "29 minutes");
  assert.equal((await row()).headline, "Verifying: Retries land with backoff");

  kit.clock.now += 60_000;
  await kit.tick();
  await settled();
  const reason = "its verifier showed no activity for 30 minutes";
  assert.deepEqual(verdict(), { state: "could-not-run", at: kit.clock.now, verifierThreadId, reason });
  assert.equal(kit.thread(verifierThreadId).status, "idle", "the verifier no longer holds the agent's environment");
  assert.deepEqual([(await row()).lane, (await row()).headline], ["needs-you", `Couldn't verify, as ${reason}: Retries land with backoff`]);
  const round = (await opened()).rounds.at(-1);
  assert.deepEqual(round?.body.verdict, { state: "could-not-run", verifierThreadId, reason }, "the opened issue has the reason and the verifier to link");
  assert.equal(round?.round.verdict?.step?.at, kit.clock.now, "and its round, when it ended");
  assert.match(doorbells().at(-1) ?? "", /handed off: done, could not be verified$/);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Couldn't verify: its verifier showed no activity for 30 minutes\./);
});

test("a verifier silent for 30 minutes after an ask was declined counts from the decline, and its reason names the ask", async () => {
  const { kit, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  kit.clock.now += 20 * 60_000;
  await kit.ask(verifierThreadId, RECONNECT);
  await settled();
  kit.clock.now += 29 * 60_000;
  await kit.tick();
  await settled();
  assert.equal(verdict().state, "running", "49 minutes since it started, 29 since the decline");

  kit.clock.now += 60_000;
  await kit.tick();
  await settled();
  assert.deepEqual(verdict(), {
    state: "could-not-run",
    at: kit.clock.now,
    verifierThreadId,
    reason: 'its verifier showed no activity for 30 minutes, after the plugin declined what it asked a person ("Reconnect GitHub on ChatGPT")',
  });
});

test("while a verifier's ask is pending its row says so, the opened issue links the verifier, and the tick declines an ask whose event was missed", async () => {
  const { kit, row, opened, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  // As bb leaves it when the plugin missed the event (a reload): the ask pending, nothing announced.
  const thread = kit.thread(verifierThreadId);
  thread.asks.push({ id: "pint_missed", status: "pending", origin: { kind: "provider" }, payload: RECONNECT });
  thread.hasPendingInteraction = true;

  assert.deepEqual([(await row()).lane, (await row()).headline], ["verifying", "Verifying, its verifier asking for an answer or an approval, which the plugin declines: Retries land with backoff"]);
  assert.deepEqual((await opened()).rounds.at(-1)?.body.verdict, { state: "running", verifierThreadId });

  await kit.tick();
  await settled();
  assert.deepEqual(kit.askAnswers.answered, [{ threadId: verifierThreadId, interactionId: "pint_missed", how: "decline" }]);
  assert.equal(verdict().state, "running");
  assert.equal((await row()).headline, "Verifying: Retries land with backoff");
});

test("a reload while the plugin reads a quiet verifier's environment leaves its one reminder to the new instance", async () => {
  const { kit, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  kit.environments.holding = true;
  await kit.idle(verifierThreadId, "All three pass.");
  assert.equal(kit.environments.held.length, 1, "the old instance is reading the environment");

  kit.reload();
  kit.environments.holding = false;
  kit.environments.held.splice(0).forEach((release) => release());
  await settled();
  const checkout = { headSha: HEAD, changedFiles: [], changedFileCount: 0 };
  assert.deepEqual([verdict(), kit.delivered(verifierThreadId)], [{ state: "running", verifierThreadId, nudged: false, declined: [], checkout }, []], "the old instance neither marks nor sends it");

  await kit.tick();
  await settled();
  assert.deepEqual([verdict(), kit.delivered(verifierThreadId).length], [{ state: "running", verifierThreadId, nudged: true, declined: [], checkout }, 1], "the new instance reminds it once");
});

test("a verifier whose thread is archived is given up on at the next tick", async () => {
  const { kit, verdict, verifier, handOff } = await withAgent();
  await handOff();
  const verifierThreadId = verifier();
  kit.thread(verifierThreadId).archivedAt = Date.now();
  await kit.tick();
  assert.deepEqual(verdict(), { state: "could-not-run", at: kit.clock.now, verifierThreadId, reason: "its verifier thread was archived or deleted before it returned a verdict" });
});

test("a second done handoff supersedes the first verdict and stops its verifier, whose verdict is then refused", async () => {
  const { kit, coordinatorId, agentThreadId, doorbells, latest, check, verifier, handOff } = await withAgent();
  await handOff();
  const first = latest();
  const firstVerifier = verifier();

  await kit.startTurn(agentThreadId); // the user asks the agent for one more change
  kit.commit(agentThreadId, NEXT_SHA);
  await handOff(NEXT_SHA);
  assert.deepEqual(kit.store.handoff(first.handoff.id)?.check?.verdict, { state: "superseded" });
  assert.equal(kit.thread(firstVerifier).status, "idle", "stopped");
  assert.notEqual(verifier(), firstVerifier);

  assert.ok(isRefusal(await kit.call("issue_verdict", PASSES, firstVerifier)));
  await kit.call("issue_verdict", PASSES, verifier());
  await settled();
  assert.equal(doorbells().length, 1, "only the newer handoff is announced");
  assert.deepEqual(
    takeUnread(kit.store, coordinatorId, Date.now()).map(({ event }) => event.kind === "checked" && event.checkId),
    [check().id],
  );
});

/** How many handoffs, checks and inbox events the plugin's database holds. */
const rowCounts = (db: ReturnType<typeof memoryStorage>["db"]): number[] =>
  ["handoffs", "checks", "events"].map((table) => z.object({ count: z.number() }).parse(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).count);

/** What agent_handoff answers a repeat done handoff of HEAD whose check stands `where`. */
const repeatRefusal = (where: string): string =>
  `agent_handoff is refused and nothing was saved: ${HEAD} is checked out on a clean tree, as when you handed it off, and its check ${where}. That done handoff still stands. Hand off again only once you commit. To tell your regional manager something about this turn, use issue_comment. Stop here.`;

test("a repeat done handoff of the same clean commit is refused, storing nothing, while its check is under way and once it passed", async () => {
  const { db, storage } = memoryStorage();
  const { kit, agentThreadId, latest, verdict, verifier, handOff, verdictReturned } = await withAgent({ storage });
  await handOff();
  const first = latest().handoff.id;
  const running = verifier();
  const stored = rowCounts(db);

  await kit.startTurn(agentThreadId); // the manager sends a1 an errand, and it hands off again out of habit
  const pending = await kit.call("agent_handoff", DONE, agentThreadId);
  assert.ok(isRefusal(pending));
  assert.equal(textOf(pending), repeatRefusal("is still under way, and its verdict reaches your regional manager by itself"));
  assert.deepEqual(rowCounts(db), stored, "no handoff, check or inbox event");
  assert.equal(verifier(), running, "the check goes on");
  await kit.idle(agentThreadId, "Done with the errand.");

  await verdictReturned(PASSES);
  await settled();
  assert.equal(verdict().state, "returned");
  const passed = rowCounts(db);
  await kit.startTurn(agentThreadId);
  const repeat = await kit.call("agent_handoff", DONE, agentThreadId);
  assert.equal(textOf(repeat), repeatRefusal("passed verification"));
  assert.deepEqual(rowCounts(db), passed, "no handoff, check or inbox event");
  assert.equal(latest().handoff.id, first, "the first done handoff still stands");
});

test("a repeat done handoff of the same clean commit is refused, storing nothing, once its failed verdict was accepted", async () => {
  const { db, storage } = memoryStorage();
  const { kit, threadId, coordinatorId, agentThreadId, row } = await withAgent({ storage });
  await failsVerification(kit, coordinatorId, agentThreadId, "review");
  const accept = await kit.call("issue_update", { id: "WEB-1", status: "in-review", decision: "Every criterion passes; the cap is polish." }, threadId);
  assert.equal(isRefusal(accept), false, textOf(accept));
  const accepted = rowCounts(db);

  const repeat = await kit.call("agent_handoff", DONE, agentThreadId); // a1, in its fix round's turn, finds nothing to change
  assert.ok(isRefusal(repeat));
  assert.equal(textOf(repeat), repeatRefusal("failed verification, and your regional manager accepted it as it is"));
  assert.deepEqual(rowCounts(db), accepted, "no handoff, check or inbox event");

  await kit.idle(agentThreadId, "Stopped, as the refusal said."); // that fix round's turn ends with the code unchanged
  await settled();
  await kit.startTurn(agentThreadId);
  const later = await kit.call("agent_handoff", DONE, agentThreadId);
  assert.equal(textOf(later), repeatRefusal("failed verification, and your regional manager accepted it as it is"), "the accept still stands a turn later");
  assert.equal((await row()).lane, "in-review");
  assert.deepEqual(rowCounts(db).slice(0, 2), accepted.slice(0, 2), "no second handoff or check");
});

test("an accept made while the fix round's turn end is judged stands: the end of that turn leaves the code to decide, and a repeat done handoff is still refused", async () => {
  const { db, storage } = memoryStorage();
  const { kit, threadId, coordinatorId, agentThreadId, row, latest, check } = await withAgent({ storage, turnWaitMs: 60_000 });
  await failsVerification(kit, coordinatorId, agentThreadId, "review");
  const failed = check().id;
  kit.git.holding = true;
  const judged = kit.idle(agentThreadId, "Read the findings; nothing to change."); // the fix round's turn ends without a handoff
  assert.ok(await turnsUntil(() => kit.git.held.length === 1), "the turn end's read of the environment is held");

  const accept = await kit.call("issue_update", { id: "WEB-1", status: "in-review", decision: "Every criterion passes; the cap is polish." }, threadId);
  assert.equal(isRefusal(accept), false, textOf(accept));
  kit.git.holding = false;
  for (const release of kit.git.held.splice(0)) release();
  await judged;
  await settled();
  assert.notEqual(latest().handoff.standsThrough, null, "the done handoff still stands: its code was unchanged");
  const accepted = rowCounts(db);

  await kit.startTurn(agentThreadId);
  const repeat = await kit.call("agent_handoff", DONE, agentThreadId);
  assert.equal(textOf(repeat), repeatRefusal("failed verification, and your regional manager accepted it as it is"));
  assert.deepEqual([check().id, check().acceptedAt !== null], [failed, true], "the accept stands");
  assert.deepEqual(rowCounts(db).slice(0, 2), accepted.slice(0, 2), "no second handoff or check");
  assert.equal((await row()).lane, "in-review");
});

test("a done handoff of a commit that passed gets a check of its own once a turn since changed the code, even back to that commit", async () => {
  const { kit, agentThreadId, latest, verdict, handOff, verdictReturned } = await withAgent();
  await handOff();
  await verdictReturned(PASSES);
  await settled();
  await kit.startTurn(agentThreadId);
  kit.commit(agentThreadId, NEXT_SHA);
  await kit.idle(agentThreadId, "Tried another approach.");
  await settled();
  assert.equal(latest().handoff.standsThrough, null, "that turn voided the done handoff");

  await kit.startTurn(agentThreadId);
  kit.commit(agentThreadId, HEAD); // and a1 goes back to the commit that passed
  assert.match(textOf(await kit.call("agent_handoff", DONE, agentThreadId)), /^Handed off\. Once this turn of yours ends, a verifier checks your commit/);
  assert.equal(verdict().state, "queued");
});

test("a repeat done handoff after a failure nobody accepted, or of a dirty tree, gets a check of its own", async () => {
  const { db, storage } = memoryStorage();
  const { kit, agentThreadId, latest, check, verdict, settlement, handOff, verdictReturned } = await withAgent({ storage });
  await handOff();
  await verdictReturned(FAILS);
  await settled();
  assert.equal(settlement().kind, "sent-back", "its findings went back to a1");
  const [handoffs, checks] = rowCounts(db);

  assert.match(textOf(await kit.call("agent_handoff", DONE, agentThreadId)), /^Handed off\. Once this turn of yours ends, a verifier checks your commit/);
  assert.deepEqual(rowCounts(db).slice(0, 2), [(handoffs ?? 0) + 1, (checks ?? 0) + 1]);
  const { subject } = check();
  assert.deepEqual([subject.kind === "handoff" && subject.headSha, verdict().state], [HEAD, "queued"], "a new check of the same commit, counted toward the cap if it fails");
  const queued = latest().handoff.id;

  const environmentId = kit.thread(agentThreadId).environmentId ?? assert.fail("no environment");
  kit.git.changedFiles.set(environmentId, 1);
  assert.match(textOf(await kit.call("agent_handoff", DONE, agentThreadId)), /^Handed off\./, "a tree that isn't clean is checked, as its check fails on it");
  const dirty = latest().handoff.id;
  assert.notEqual(dirty, queued);

  kit.git.changedFiles.set(environmentId, 0);
  assert.match(textOf(await kit.call("agent_handoff", DONE, agentThreadId)), /^Handed off\./, "once cleaned, as the check under way judges the dirty tree");
  assert.notEqual(latest().handoff.id, dirty);
});

test("a verifier bb won't start leaves the row Couldn't verify, with bb's reason; one whose answer alone was lost runs", async () => {
  const lost = await withAgent();
  lost.kit.spawns.created = false;
  lost.kit.spawns.answer = "lost";
  await lost.handOff();
  assert.deepEqual(lost.verdict(), { state: "could-not-run", at: lost.kit.clock.now, verifierThreadId: null, reason: "bb did not start a verifier: socket hang up" });
  assert.equal((await lost.row()).headline, "Couldn't verify, as bb did not start a verifier: socket hang up: Retries land with backoff");
  assert.match(lost.doorbells()[0] ?? "", /could not be verified$/);

  const bound = await withAgent();
  bound.kit.spawns.answer = "lost";
  await bound.handOff();
  assert.equal(bound.verdict().state, "running", "bound through thread.created");
});

test("the verifier runs on the regional manager's model when the agent's differs", async () => {
  const { kit, threadId, verifier, handOff } = await withAgent();
  const coordinator = kit.thread(threadId).execution ?? assert.fail("no execution");
  coordinator.model = "sonnet"; // the regional manager's latest turn ran on another model than its agent's
  await handOff();
  assert.deepEqual([kit.thread(verifier()).providerId, kit.thread(verifier()).execution?.model], ["claude-code", "sonnet"]);
});

test("with no other provider the verifier runs on another model of the agent's, then on the agent's own, which its verdict says", async () => {
  const sibling = await withAgent();
  sibling.kit.providers.list = sibling.kit.providers.list.filter((provider) => provider.id === "claude-code");
  await sibling.handOff();
  assert.deepEqual([sibling.kit.thread(sibling.verifier()).providerId, sibling.kit.thread(sibling.verifier()).execution?.model], ["claude-code", "sonnet"]);

  const alone = await withAgent();
  alone.kit.providers.list = [
    { id: "claude-code", available: true, models: [{ model: "opus", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: levels("low", "medium", "high", "max") }] },
    { id: "codex", available: true, models: null },
    { id: "pi", available: false, models: [{ model: "pi-1", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low") }] },
  ];
  await alone.handOff();
  assert.deepEqual([alone.kit.thread(alone.verifier()).providerId, alone.kit.thread(alone.verifier()).execution?.model], ["claude-code", "opus"]);
  await alone.kit.call("issue_verdict", PASSES, alone.verifier());
  const verdict = alone.verdict();
  assert.ok(verdict.state === "returned");
  assert.equal(verdict.sameModel, true);
});

test("no registered tool can change whether a regional manager verifies, whoever calls it with whatever input", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, verifier, handOff } = await withAgent();
  await handOff();
  const callers = [threadId, agentThreadId, verifier()];
  const inputs = [{}, { verify: false }, { coordinatorId, verify: false }, { id: "WEB-1", verify: false, enabled: false, verifier: null }];
  for (const { name, parameters } of kit.tools()) {
    // why keys only: a value such as the result "unverifiable" is no way in. why not `verifier`: it
    // names what checks an issue (a provider and a model, or null for the plugin's pick), never whether.
    assert.doesNotMatch(JSON.stringify(z.toJSONSchema(parameters, { io: "input" })), /"(?!verifier")[^"]*verif[^"]*":/i, `${name} takes no field about verification`);
    for (const caller of callers) for (const input of inputs) await kit.call(name, input, caller).catch(() => undefined);
  }
  assert.equal(kit.store.verifies(coordinatorId), true);
  assert.ok(!takeUnread(kit.store, coordinatorId, Date.now()).some(({ event }) => event.kind === "verification-toggled"));
});

test("a done handoff's verifier runs on the verifier named on its issue, and the verdict says so", async () => {
  const { kit, threadId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId, { doneCriteria: CRITERIA, verifier: { providerId: "claude-code", model: "sonnet" } });
  await kit.call("agent_handoff", DONE, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  const running = kit.store.openChecks()[0]?.verdict;
  const verifier = kit.thread(running?.state === "running" ? running.verifierThreadId : assert.fail("no verifier running"));
  assert.deepEqual([verifier.providerId, verifier.execution?.model, verifier.execution?.reasoningLevel], ["claude-code", "sonnet", "high"]);

  await kit.call("issue_verdict", PASSES, verifier.id);
  await settled();
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /checked at 0123456789abcdef0123456789abcdef01234567 by a verifier on claude-code sonnet, as named on WEB-1\./);
});

test("a verifier named that bb can't run in the agent's environment is passed over for today's choice, and the verdict says why", async () => {
  const { kit, threadId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId, { doneCriteria: CRITERIA, verifier: { providerId: "codex", model: "gpt-default" } });
  // bb lists codex there, but can't load its models in the agent's environment.
  kit.providers.list = kit.providers.list.map((provider) => (provider.id === "codex" ? { ...provider, models: null } : provider));
  await kit.call("agent_handoff", DONE, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  const running = kit.store.openChecks()[0]?.verdict;
  const verifier = kit.thread(running?.state === "running" ? running.verifierThreadId : assert.fail("no verifier running"));
  assert.deepEqual([verifier.providerId, verifier.execution?.model], ["claude-code", "sonnet"], "another model of the agent's provider, as today");

  await kit.call("issue_verdict", PASSES, verifier.id);
  await settled();
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /by a verifier on claude-code sonnet, not the codex gpt-default named on WEB-1: bb can't run it in a1's environment\./);
});

test("a verifier named while a check runs leaves that check as it is, and applies to the next handoff", async () => {
  const { kit, threadId, coordinatorId, check, verifier, handOff } = await withAgent();
  await handOff();
  const running = verifier();
  assert.equal(
    withoutLinks(textOf(await kit.call("issue_update", { id: "WEB-1", verifier: { providerId: "claude-code", model: "sonnet" } }, threadId))),
    "Updated WEB-1. claude-code sonnet (high) is now WEB-1's first choice of verifier for its done handoffs, and its final check as a parent, from the next one on: each runs on it when bb lists it where the check runs and no agent whose work it checks ran on it. A check already running keeps its own.",
  );
  assert.equal(check().verifier, null);
  assert.equal(verifier(), running);
  assert.deepEqual(kit.store.issue(coordinatorId, i1)?.verifier, { providerId: "claude-code", model: "sonnet", reasoningLevel: "high" });
});

test("an issue's third failed verdict, by a fresh agent with its fix round unspent, is checked and sent to nobody, and the plugin asks the user at the cap", async () => {
  const { kit, threadId, coordinatorId, agentThreadId, doorbells, row } = await withAgent();
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  assert.deepEqual(kit.store.decisions(coordinatorId), [], "two failures ask nothing");

  const fresh = threadIn(textOf(await kit.call("agent_start", { issue: "WEB-1" }, threadId)));
  const a2 = agentIdSchema.parse("a2");
  assert.equal(kit.store.agent(coordinatorId, a2)?.fixRounds, 0, "a fresh agent, its fix round unspent");
  const sentBefore = kit.sent().length;
  await failsVerification(kit, coordinatorId, fresh);

  const third = kit.store.latestHandoff(coordinatorId, a2)?.check?.verdict;
  assert.deepEqual(third?.state === "returned" && third.settlement, { kind: "checked", refused: null, ci: { kind: "none" } });
  assert.deepEqual(kit.sent().slice(sentBefore).filter((args) => args.threadId === fresh || args.threadId === agentThreadId), [], "nothing went to either agent");
  assert.equal(kit.store.agent(coordinatorId, a2)?.fixRounds, 0, "no round was spent");
  assert.deepEqual(kit.store.decisions(coordinatorId).map(({ id, issueId, cap, outcome }) => ({ id, issueId, cap, outcome })), [{ id: "d1", issueId: i1, cap: 3, outcome: null }]);
  assert.equal((await row()).needsYou, "At its cap of 3 failed verifications: ✗ Failed verification: Retries land with backoff");
  assert.match(doorbells().at(-1) ?? "", /- WEB-1 "Add retries" \(a2\) handed off: done, failed verification; WEB-1's 3rd failed verification, its cap: nothing went back to an agent, and the plugin asked the user \(d1\)$/);
  assert.match(
    textOf(await kit.call("crew_catch_up", {}, threadId)),
    /This was WEB-1's 3rd failed verification, its cap: nothing went back to an agent, and the plugin asked the user \(d1\)\. Until the user answers d1, agent_start, agent_message and an accept of WEB-1 are refused\./,
  );
});

test("a failure settled while a cap question is open, as when a person wakes the agent, goes back to nobody and asks nothing more", async () => {
  const { kit, threadId, coordinatorId, agentThreadId } = await withAgent();
  const fresh = await toCap(kit, threadId, coordinatorId, "WEB-1", agentThreadId);
  const a2 = agentIdSchema.parse("a2");
  assert.equal(kit.store.decisions(coordinatorId).length, 1, "the third asked");

  await kit.startTurn(fresh); // a person types to a2, which works and hands off again
  const sentBefore = kit.sent().length;
  await failsVerification(kit, coordinatorId, fresh);
  const fourth = kit.store.latestHandoff(coordinatorId, a2)?.check?.verdict;
  assert.deepEqual(fourth?.state === "returned" && fourth.settlement, { kind: "checked", refused: null, ci: { kind: "none" } });
  assert.deepEqual(kit.sent().slice(sentBefore).filter((args) => args.threadId === fresh), [], "sent to nobody, though a2's round is unspent");
  assert.equal(kit.store.agent(coordinatorId, a2)?.fixRounds, 0);
  assert.deepEqual(kit.store.decisions(coordinatorId).map(({ cap, outcome }) => ({ cap, outcome })), [{ cap: 3, outcome: null }], "and asked nothing more");
});

/** The sections of a first message, each from its heading: what a test compares where a brief must not change. */
const headingsOf = (prompt: string): string[] => prompt.split("\n\n").filter((part) => part.startsWith("#")).map((part) => part.split("\n")[0] ?? "");

test("the fix round sent back to the agent lists each anchored must-fix with what it breaks, and only counts the confirmed and downgraded findings, which it doesn't carry", async () => {
  const { kit, agentThreadId, check, verifier, handOff } = await withAgent();
  kit.reviewers.reportAtOnce = false;
  const findings = [
    { title: "The backoff never caps", file: "src/retry.ts", line: 42, severity: "must-fix", claim: "The backoff never caps." },
    { title: "The jitter is computed twice", file: "src/retry.ts", line: 7, severity: "should-fix", claim: "The jitter is computed twice." },
    { title: "The imports break REVIEW.md's order", file: "src/retry.ts", line: 3, severity: "must-fix", claim: "The imports break REVIEW.md's order." },
    { title: "The padding differs from the row's", file: "src/retry.css", line: 2, severity: "nit", claim: "The padding differs from the row's." },
  ];
  await handOff();
  const review = check().review;
  const reviewer = review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
  await kit.call("issue_review", { findings }, reviewer);
  await kit.idle(reviewer, "Reviewed.");
  await settled();
  const triage = [
    { finding: 1, result: "anchored", anchor: "brief", reason: "The brief says retries back off; this never stops doubling." },
    { finding: 2, result: "confirmed", reason: "Both calls sit on line 7." },
    { finding: 3, result: "downgraded", to: "nit", reason: "Neither the brief nor a criterion names the import order." },
    { finding: 4, result: "rejected", reason: "Taste." },
  ];
  const verifierThreadId = verifier();
  await kit.call("issue_verdict", { ...PASSES, triage }, verifierThreadId);
  await kit.idle(verifierThreadId, "Verdict returned.");

  const sent = kit.delivered(agentThreadId).at(-1) ?? assert.fail("nothing reached the agent");
  assert.match(sent, /- The backoff never caps\n {2}`src\/retry\.ts:42` \(must-fix\): The backoff never caps\.\n {2}The verifier: Anchored, as it breaks a requirement the issue's brief states explicitly\. The brief says retries back off; this never stops doubling\./);
  assert.doesNotMatch(sent, /jitter is computed twice|Both calls sit/, "no confirmed should-fix");
  assert.doesNotMatch(sent, /REVIEW\.md's order|import order/, "no downgraded finding");
  assert.doesNotMatch(sent, /padding|Taste/, "no rejected finding");
  assert.match(sent, /### Other review findings\n\n2 more review findings held without failing the verdict, so this round doesn't carry them\. Only an anchored must-fix goes back to the agent/);
});

test("issue_verdict refuses a must-fix triaged confirmed, an anchored should-fix or nit and a downgrade to the same severity, each naming the finding and a way forward that works, and stores an anchored and a downgraded entry", async () => {
  const { kit, check, verifier, handOff } = await withAgent();
  kit.reviewers.reportAtOnce = false;
  const findings = [
    { title: "The backoff never caps", file: "src/retry.ts", line: 42, severity: "must-fix", claim: "The backoff never caps." },
    { title: "The jitter is computed twice", file: "src/retry.ts", line: 7, severity: "should-fix", claim: "The jitter is computed twice." },
    { title: "The helper's name says nothing about backoff", file: "src/retry.ts", line: null, severity: "must-fix", claim: "The helper's name says nothing about backoff." },
    { title: "The padding differs from the row's", file: "src/retry.css", line: 2, severity: "nit", claim: "The padding differs from the row's." },
  ];
  await handOff();
  const review = check().review;
  const reviewer = review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
  await kit.call("issue_review", { findings }, reviewer);
  await kit.idle(reviewer, "Reviewed.");
  await settled();

  const anchored = { finding: 1, result: "anchored", anchor: "brief", reason: "The brief says retries back off; this never stops doubling." };
  const confirmed = { finding: 2, result: "confirmed", reason: "Both calls sit on line 7." };
  const downgraded = { finding: 3, result: "downgraded", to: "nit", reason: "A name breaks none of the five." };
  const nit = { finding: 4, result: "confirmed", reason: "Row padding is 8px, this is 6px." };
  const refusals = [
    [[{ finding: 1, result: "confirmed", reason: anchored.reason }, confirmed, downgraded, nit], "finding 1, the must-fix at `src/retry.ts:42`: a must-fix that holds is anchored, naming the anchor it meets, or downgraded, never just confirmed."],
    [[anchored, { ...confirmed, result: "anchored", anchor: "criterion" }, downgraded, nit], "finding 2, the should-fix at `src/retry.ts:7`: only a must-fix is anchored, and this one is a should-fix: confirm it, or downgrade it to nit."],
    [[anchored, confirmed, { ...downgraded, to: "must-fix" }, nit], "finding 3, the must-fix at `src/retry.ts`: a downgrade goes lower than the reviewer's must-fix, and must-fix isn't: anchor it, naming the anchor it meets, or downgrade it to should-fix or nit."],
    [[anchored, confirmed, downgraded, { ...nit, result: "anchored", anchor: "brief" }], "finding 4, the nit at `src/retry.css:2`: only a must-fix is anchored, and this one is a nit: confirm it."],
    [[anchored, confirmed, downgraded, { ...nit, result: "downgraded", to: "nit" }], "finding 4, the nit at `src/retry.css:2`: a downgrade goes lower than the reviewer's nit, and nit isn't: confirm it."],
  ] as const;
  for (const [triage, why] of refusals) {
    const refused = await kit.call("issue_verdict", { ...PASSES, triage }, verifier());
    assert.ok(isRefusal(refused));
    assert.equal(textOf(refused), `issue_verdict is refused and nothing was saved: ${why}`);
    assert.equal(check().verdict.state, "running", "nothing was saved");
  }

  const verifierThreadId = verifier();
  // The refusals' ways forward, followed: the must-fix anchored, the should-fix confirmed, the must-fix downgraded, the nit confirmed.
  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, triage: [anchored, confirmed, downgraded, nit] }, verifierThreadId)), /^Verdict recorded/);
  await kit.idle(verifierThreadId, "Verdict returned.");
  const stored = check().verdict;
  assert.deepEqual(stored.state === "returned" && stored.triage, [
    { ...findings[0], origin: "new", result: "anchored", anchor: "brief", steps: null, reason: anchored.reason },
    { ...findings[1], origin: "new", result: "confirmed", reason: confirmed.reason },
    { ...findings[2], origin: "new", result: "downgraded", to: "nit", reason: downgraded.reason },
    { ...findings[3], origin: "new", result: "confirmed", reason: nit.reason },
  ]);
  const tool = kit.tools().find(({ name }) => name === "issue_verdict") ?? assert.fail("no issue_verdict");
  assert.match(JSON.stringify(z.toJSONSchema(tool.parameters)), /For a downgrade, why the lower severity fits; for a downgraded must-fix, that it meets no anchor, as a principle violation or a bug that needs a contrived setup, or that it is marked missed\./, "a downgrade's reason asks why the lower severity fits, and the no-anchor reason only of a must-fix");
});

// why 4,096: bb truncates a tool's instructions past it, cutting the rules at their tail.
test("issue_verdict's instructions, like every tool's, fit within bb's 4,096-character cap", async () => {
  const { kit } = await withAgent();
  const tools = kit.tools();
  assert.ok(tools.some(({ name, instructions }) => name === "issue_verdict" && instructions !== null), "issue_verdict has instructions");
  for (const { name, instructions } of tools) assert.ok((instructions ?? "").length <= 4_096, `${name}'s instructions are ${instructions?.length} characters`);
});

// why 3,600: room under bb's 4,096 for the rules the instructions quote to grow; the writing rules live in the verifier's rules and its skill.
test("issue_verdict's instructions stay within 3,600 characters, and the verifier's rules and its skill carry \"How you write your verdict\"", async () => {
  const { kit, verifier, handOff } = await withAgent();
  await handOff();
  const instructions = kit.tools().find(({ name }) => name === "issue_verdict")?.instructions ?? assert.fail("no instructions");
  assert.ok(instructions.length <= 3_600, `${instructions.length} characters`);
  assert.match(instructions, /result, shows, evidence[\s\S]*title, claim, anchor, steps[\s\S]*severity, title, detail/, "the instructions name the fields only");
  assert.match(instructions, /- attachments: screenshots, recordings or logs, as your rules say, saved in \$BB_THREAD_STORAGE; each about opens "Criterion N:"\./, "what to attach, where, and how its about line opens");
  const skill = readFileSync(join(import.meta.dirname, "..", "..", "..", "skills", "verifying", "SKILL.md"), "utf8").replace(/\s+/g, " ");
  const rules = (kit.configurationFor(verifier(), {}).instructions ?? assert.fail("no rules")).replace(/\s+/g, " ");
  for (const [place, text] of Object.entries({ rules, skill })) {
    for (const rule of [
      /How you write your verdict/,
      /shows\W+ one line per criterion, at most 140 characters, saying what the run showed, not that it passed: "CI on #271 at 2f90cdf passed under Node 22\."/,
      /evidence\W+ the command and the lines that decide it, nothing else; for a fail, the failing lines\./,
      /reason\W+ one line, at most 160 characters: what you ran or read that decided the triage\. Don't restate the reviewer's claim/,
      /steps\W+ one action per step, at most six, each a line: "Record the CSV approval through issue_update\."/,
      /blocking and findings\W+ a title like a reviewer's \(what goes wrong, at most 80 characters/,
      /Plain words and contractions, no filler or hype; cut content, not grammar\./,
      /a log only when it shows a failure, or something your evidence lines can't carry\W+never (attach )?a passing test or check run\W+(whose|its) command and result go in evidence/i,
    ]) assert.match(text, rule, place);
  }
});

test("issue_verdict refuses a criterion without shows or over 140 characters, a triage reason over 160 or on two lines, more than 6 steps or a step over 160, and a blocking defect without a title, saving nothing; within the caps it records", async () => {
  const { kit, check, verifier, handOff } = await withAgent();
  kit.reviewers.reportAtOnce = false;
  await handOff();
  const review = check().review;
  const reviewer = review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
  await kit.call("issue_review", { findings: [{ title: "A dead endpoint is retried forever", file: "src/retry.ts", line: 42, severity: "must-fix", claim: "The backoff never caps." }] }, reviewer);
  await kit.idle(reviewer, "Reviewed.");
  await settled();

  const steps = ["Point a webhook at a dead endpoint.", "Watch the queue: it never drains."];
  const anchored = { finding: 1, result: "anchored", anchor: "bug", steps, reason: "Ran it against a dead endpoint for 5 minutes: 300 retries." };
  const crash = { title: "`node cli.js` crashes on an empty counts.json", claim: "It parses the file unchecked.", anchor: "bug", steps: ["Create an empty counts.json.", "Run node cli.js."] };
  const valid = { ...PASSES, triage: [anchored], blocking: [crash] };
  const [first, second] = PASSES.criteria;
  const { shows: _, ...unshown } = first;
  const { title: __, ...untitled } = crash;
  const refused: [string, object, (string | number)[]][] = [
    ["a criterion without shows", { ...valid, criteria: [unshown, second] }, ["criteria", 0, "shows"]],
    ["shows over 140", { ...valid, criteria: [{ ...first, shows: "x".repeat(141) }, second] }, ["criteria", 0, "shows"]],
    ["shows on two lines", { ...valid, criteria: [{ ...first, shows: "Ran it.\nIt passed." }, second] }, ["criteria", 0, "shows"]],
    ["a reason over 160", { ...valid, triage: [{ ...anchored, reason: "x".repeat(161) }] }, ["triage", 0, "reason"]],
    ["a reason on two lines", { ...valid, triage: [{ ...anchored, reason: "Ran it.\n300 retries." }] }, ["triage", 0, "reason"]],
    ["a reason ending in a line break", { ...valid, triage: [{ ...anchored, reason: "Ran the tests.\n" }] }, ["triage", 0, "reason"]],
    ["a reason opening with a line break", { ...valid, triage: [{ ...anchored, reason: "\nRan the tests." }] }, ["triage", 0, "reason"]],
    ["shows ending in a line break", { ...valid, criteria: [{ ...first, shows: "Ran it.\n" }, second] }, ["criteria", 0, "shows"]],
    ["a title ending in a line break", { ...valid, blocking: [{ ...crash, title: `${crash.title}\n` }] }, ["blocking", 0, "title"]],
    ["a step ending in a line break", { ...valid, triage: [{ ...anchored, steps: ["Point a webhook at a dead endpoint.\n"] }] }, ["triage", 0, "steps", 0]],
    ["7 steps", { ...valid, triage: [{ ...anchored, steps: Array.from({ length: 7 }, (_, i) => `Step ${i + 1}.`) }] }, ["triage", 0, "steps"]],
    ["a step over 160", { ...valid, triage: [{ ...anchored, steps: ["x".repeat(161)] }] }, ["triage", 0, "steps", 0]],
    ["a step in the old numbered line", { ...valid, triage: [{ ...anchored, steps: "1. Point a webhook at a dead endpoint. 2. Watch the queue." }] }, ["triage", 0, "steps"]],
    ["a defect's 7 steps", { ...valid, blocking: [{ ...crash, steps: Array.from({ length: 7 }, (_, i) => `Step ${i + 1}.`) }] }, ["blocking", 0, "steps"]],
    ["a blocking defect without a title", { ...valid, blocking: [untitled] }, ["blocking", 0, "title"]],
    ["a title over 80", { ...valid, blocking: [{ ...crash, title: "x".repeat(81) }] }, ["blocking", 0, "title"]],
    ["evidence over 2,000", { ...valid, criteria: [{ ...first, evidence: "x".repeat(2_001) }, second] }, ["criteria", 0, "evidence"]],
    ["a claim over 1,200", { ...valid, blocking: [{ ...crash, claim: "x".repeat(1_201) }] }, ["blocking", 0, "claim"]],
    ["a finding as free prose", { ...valid, findings: ["The log repeats the payload (should-fix)."] }, ["findings", 0]],
  ];
  for (const [what, input, path] of refused) {
    await assert.rejects(kit.call("issue_verdict", input, verifier()), (error) => error instanceof z.ZodError && error.issues.some((issue) => JSON.stringify(issue.path) === JSON.stringify(path)), what);
  }
  assert.equal(check().verdict.state, "running", "nothing was saved");

  const limits = { ...valid, criteria: [{ ...first, shows: "x".repeat(140) }, second], triage: [{ ...anchored, reason: "x".repeat(160), steps: Array.from({ length: 6 }, () => "x".repeat(160)) }] };
  assert.match(textOf(await kit.call("issue_verdict", limits, verifier())), /^Verdict recorded/, "at each cap it records");
});

test("issue_verdict refuses a bug anchored without the normal-use steps that reach it; a principle violation and a contrived race downgraded to should-fix leave a verdict that passes every criterion Verified, with nothing sent back", async () => {
  const { kit, agentThreadId, row, check, verifier, handOff } = await withAgent();
  kit.reviewers.reportAtOnce = false;
  const findings = [
    { title: "A handoff's report and row writes have no failure test", file: "src/server/store/store.ts", line: 88, severity: "must-fix", claim: "REVIEW.md: the handoff writes its report and its row with no test that fails one write. Meets no anchor." },
    { title: "A second handoff mid-await sends the findings twice", file: "src/retry.ts", line: 12, severity: "must-fix", claim: "A read held mid-await while a second handoff lands sends the findings twice. A bug." },
  ];
  await handOff();
  const review = check().review;
  const reviewer = review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
  await kit.call("issue_review", { findings }, reviewer);
  await kit.idle(reviewer, "Reviewed.");
  await settled();
  const principle = { finding: 1, result: "downgraded", to: "should-fix", reason: "It holds, and a REVIEW.md rule meets no anchor: the brief doesn't state it." };

  const race = { finding: 2, result: "anchored", anchor: "bug", reason: "It holds when the read is held by hand." };
  const refused = await kit.call("issue_verdict", { ...PASSES, triage: [principle, race] }, verifier());
  assert.ok(isRefusal(refused));
  assert.equal(
    textOf(refused),
    "issue_verdict is refused and nothing was saved: finding 2, the must-fix at `src/retry.ts:12`: a bug anchor needs steps, the normal-use steps that reach it; a bug that needs a contrived setup to reach meets no anchor: downgrade it to should-fix.",
  );
  assert.equal(check().verdict.state, "running", "nothing was saved");
  const briefWithSteps = { finding: 1, result: "anchored", anchor: "brief", steps: ["Read the brief."], reason: "The brief names REVIEW.md." };
  assert.equal(
    textOf(await kit.call("issue_verdict", { ...PASSES, triage: [briefWithSteps, race] }, verifier())),
    "issue_verdict is refused and nothing was saved: finding 1, the must-fix at `src/server/store/store.ts:88`: a brief anchor takes no steps, as it is no bug: pass steps as null.",
    "only a bug's anchor carries steps",
  );

  // The refusal's way forward, followed: the race needs a read held mid-await, a contrived setup.
  const verifierThreadId = verifier();
  const downgraded = { finding: 2, result: "downgraded", to: "should-fix", reason: "Reached only with a read held mid-await by hand: a contrived setup." };
  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, triage: [principle, downgraded] }, verifierThreadId)), /^Verdict recorded: 2 of 2 criteria passed/);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();
  const passed = await row();
  assert.deepEqual([passed.lane, passed.headline], ["in-review", "✓ Verified: Retries land with backoff"]);
  assert.deepEqual(kit.sent().filter((args) => args.threadId === agentThreadId), [], "a passed verdict sends nothing back");
});

test("a defect the verifier finds itself outside the criteria, hit in normal use, fails a verdict whose criteria all pass: refused without its steps, it goes back to the agent, and the manager and the board name it; findings beside it never fail it", async () => {
  const { kit, threadId, agentThreadId, opened, verifier, handOff } = await withAgent();
  await handOff();
  const crash = { title: "`node cli.js` crashes on an empty counts.json", claim: "A first run killed mid-save leaves counts.json empty, and the next run parses it unchecked.", anchor: "bug" };
  const advisory = [{ severity: "should-fix", title: "A read held mid-await by hand loses an update", detail: "Only a contrived setup reaches it: hold the read by hand." }];

  const refused = await kit.call("issue_verdict", { ...PASSES, findings: advisory, blocking: [crash] }, verifier());
  assert.equal(
    textOf(refused),
    "issue_verdict is refused and nothing was saved: blocking defect 1: a bug anchor needs steps, the normal-use steps that reach it; a bug that needs a contrived setup to reach meets no anchor: report it in findings instead.",
  );
  const steps = ["Run node cli.js signup and kill it while it saves.", "Run node cli.js signup again: it throws SyntaxError."];
  const verifierThreadId = verifier();
  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, findings: advisory, blocking: [{ ...crash, steps }] }, verifierThreadId)), /^Verdict recorded: 2 of 2 criteria passed/);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();

  const sent = kit.delivered(agentThreadId).at(-1) ?? assert.fail("nothing reached the agent");
  assert.match(sent, /^## Verifier findings: a blocking defect the verifier found, though every done-criterion passed\n/);
  assert.ok(
    sent.includes(`### Blocking defects the verifier found\n\nEach of these fails the verdict on its own, whatever the done-criteria say.\n\n- ${crash.title} (blocks, as a bug hit in normal use, reached by: 1. ${steps[0]} 2. ${steps[1]}): ${crash.claim}`),
    "the agent gets the defect with its title, anchor and steps",
  );
  assert.ok(sent.includes("### Other findings\n\n- A read held mid-await by hand loses an update (should-fix): Only a contrived setup reaches it: hold the read by hand."), "the advisory finding goes beside it, by its title and severity");
  const catchUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(catchUp, /Failed verification: a blocking defect the verifier found\. 2 of 2 criteria passed/);
  assert.ok(catchUp.includes(`Blocking defects it found, each failing the verdict:\n- ${crash.title} (blocks, as a bug hit in normal use, reached by: 1. ${steps[0]} 2. ${steps[1]}): ${crash.claim}`));
  const round = (await opened()).rounds.at(-1) ?? assert.fail("no round");
  assert.deepEqual(round.round.verdict?.outcome, { kind: "fail", by: "defect" });
  const shown = round.body.verdict;
  assert.deepEqual(shown?.state === "returned" && [shown.blocking, shown.findings], [[{ ...crash, steps }], advisory], "the board lists the defect and the finding");
});

test("blocking defects an earlier verifier found carry into the next round's first message, which says to rerun a bug anchor's steps and recheck any other anchor's requirement: each needs an answer, and one still blocking fails that round though its own verifier found nothing new", async () => {
  const { kit, threadId, verifier, handOff, check } = await withAgent();
  await handOff();
  const crash = { title: "`node cli.js` crashes on an empty counts.json", claim: "It parses the file unchecked.", anchor: "bug", steps: ["Kill a run mid-save.", "Run node cli.js signup: SyntaxError."] };
  const lost = { title: "A count written twice in one run is lost", claim: "The second write replaces the first.", anchor: "regression", steps: ["Run node cli.js a b.", "counts.json holds only b."] };
  const renamed = { title: "The helper is named withRetry, not retry", claim: "The user decided on retry.", anchor: "decision", steps: null };
  const first = verifier();
  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, blocking: [crash, lost, renamed] }, first)), /^Verdict recorded/);
  await kit.idle(first, "Verdict returned.");
  await settled();

  // Round 2 fixes the lost count and the name, not the crash.
  await handOff();
  const second = verifier();
  const prompt = kit.thread(second).spawnedWith.prompt ?? assert.fail("no prompt");
  assert.ok(
    prompt.includes(
      `## Blocking defects an earlier verifier found\n\nAn earlier verifier of this issue found these itself, outside the done-criteria, and each failed its verdict. Answer every one in issue_verdict's earlierDefects by its number. Recheck each by its anchor: for a bug, safety or regression anchor, rerun its steps here, fixed only when they no longer reach it; for a criterion, brief or decision anchor, which has no steps, recheck the requirement it names, fixed when the work now meets it or the current brief and decisions no longer require it. One you answer not fixed stays blocking, and fails this verdict too.\n\n1. ${crash.title} (blocks, as a bug hit in normal use, reached by: 1. Kill a run mid-save. 2. Run node cli.js signup: SyntaxError.): ${crash.claim}\n2. ${lost.title} (blocks, as a regression: existing behaviour that breaks in normal use, reached by: 1. Run node cli.js a b. 2. counts.json holds only b.): ${lost.claim}\n3. ${renamed.title} (blocks, as it breaks a recorded decision): ${renamed.claim}`,
    ),
    "the second verifier's first message lists every defect, numbered, with their anchors and a bug's steps, and says how to recheck each kind",
  );
  const recheck = "Recheck each by its anchor: for a bug, safety or regression anchor, rerun its steps here, fixed only when they no longer reach it; for a criterion, brief or decision anchor, which has no steps, recheck the requirement it names, fixed when the work now meets it or the current brief and decisions no longer require it.";
  assert.ok(kit.tools().find(({ name }) => name === "issue_verdict")?.instructions?.includes(recheck), "issue_verdict's instructions say the same");
  const skipped = await kit.call("issue_verdict", PASSES, second);
  assert.ok(isRefusal(skipped));
  assert.equal(textOf(skipped), "issue_verdict is refused and nothing was saved: answer every earlier blocking defect; missing 1, 2, 3 of 1 to 3.", "no verdict passes that leaves an earlier defect unanswered");
  assert.equal(check().verdict.state, "running", "nothing was saved");

  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, earlierDefects: [{ defect: 1, fixed: false }, { defect: 2, fixed: true }, { defect: 3, fixed: true }] }, second)), /^Verdict recorded: 2 of 2 criteria passed/);
  await kit.idle(second, "Verdict returned.");
  await settled();
  const round2 = check().verdict;
  assert.deepEqual(round2.state === "returned" && round2.blocking, [crash], "the crash stays blocking; the fixed one is gone");
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Failed verification: a blocking defect the verifier found\. 2 of 2 criteria passed/, "round 2 does not pass");
});

test("a verifier's first message and its role's rules state the four blocking anchors, list principle violations and contrived-setup bugs as should-fix, and say a creed-qa defect outside the criteria fails the verdict only when it meets a blocking anchor", async () => {
  const { kit, verifier, handOff } = await withAgent();
  await handOff();
  const tool = kit.tools().find(({ name }) => name === "issue_verdict") ?? assert.fail("no issue_verdict");
  const places = {
    "first message": kit.thread(verifier()).spawnedWith.prompt ?? assert.fail("no prompt"),
    "role's rules": kit.configurationFor(verifier(), {}).instructions ?? assert.fail("no rules"),
    "issue_verdict's instructions": tool.instructions ?? assert.fail("no instructions"),
  };
  for (const [place, text] of Object.entries(places)) {
    for (const claim of Object.values(ANCHOR_RULE_TEXT)) assert.ok(text.includes(claim), `${place}: ${claim}`);
  }
  const qa =
    "When you run creed-qa, a defect its checks of the surrounding code turn up outside the done-criteria fails the verdict only if it meets a blocking anchor. Report one that does in issue_verdict's blocking, with its anchor and, for a bug, the normal-use steps that reach it: each one fails the verdict, as a failed criterion does. Report every other one in findings, with the severity CREW.md's Reviewers section gives it: findings never fail the verdict. A defect that meets no anchor, as a REVIEW.md or principle violation or a bug that needs a contrived setup, never fails a criterion and never makes your verdict NOT_VERIFIED.";
  assert.ok(places["first message"].includes(`## What blocks\n\nThe anchor rule: ${ANCHOR_RULE_TEXT.anchors}`), "a review with no findings still gives the anchor rule");
  assert.ok(places["first message"].includes(qa), "first message: the creed-qa rule");
  assert.ok(places["role's rules"].includes(qa), "role's rules: the creed-qa rule");
  assert.match(places["issue_verdict's instructions"], /name it as its anchor: bug, safety or regression for a bug hit in normal use, with steps, the normal-use steps that reach it; criterion, brief or decision/);
});

test("a handoff's verifier's first message ends with CREW.md whole, as its reviewer's does, holds none of the agent's report, and doesn't send it to crew_memory_read for CREW.md", async () => {
  const { kit, coordinatorId, check, verifier, handOff } = await withAgent();
  writeCrew(kit, coordinatorId);
  kit.reviewers.reportAtOnce = false;
  await handOff();
  const review = check().review;
  const reviewer = review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
  await kit.call("issue_review", { findings: [CAP_FINDING] }, reviewer);
  await kit.idle(reviewer, "Reviewed.");
  await settled();

  const prompt = kit.thread(verifier()).spawnedWith.prompt ?? assert.fail("no prompt");
  const reviewerPrompt = kit.thread(reviewer).spawnedWith.prompt ?? assert.fail("no reviewer prompt");
  assert.equal(crewPartOf(prompt), CREW_SECTION, "CREW.md, verbatim, under the heading agents get");
  assert.equal(crewPartOf(prompt), crewPartOf(reviewerPrompt), "the same section the reviewer got");
  assert.match(prompt, /## The reviewer's findings\n\n[^\n]* It reviewed as the regional manager's CREW\.md instructs reviewers\. [^\n]*\n\n1\. The backoff never caps/);
  assert.doesNotMatch(prompt, /crew_memory_read/, "CREW.md is in the message: nothing sends the verifier to read it");
  assert.doesNotMatch(prompt, /Retries land with backoff|Added exponential backoff|trust me/, "none of the handoff's summary, did or evidence");
});

test("a verifier's first message holds the issue's decisions under a Decisions heading, a recorded one and an answered question, never the plugin's own answered question at the cap; one with no decisions has no such heading", async () => {
  const plain = await withAgent();
  await plain.handOff();
  assert.doesNotMatch(plain.kit.thread(plain.verifier()).spawnedWith.prompt ?? assert.fail("no prompt"), /## Decisions/, "no decisions, no heading");

  const { kit, threadId, coordinatorId, agentThreadId } = await withAgent();
  const a2Thread = await toCap(kit, threadId, coordinatorId, "WEB-1", agentThreadId);
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decisionIdSchema.parse("d1"), answer: "One more round" });
  await kit.call("crew_ask_user", { question: "Cap the backoff at five minutes?", options: ["Yes", "No"], issue: "WEB-1" }, threadId);
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decisionIdSchema.parse("d2"), answer: "Yes" });
  await kit.call("issue_update", { id: "WEB-1", decision: "Keep the helper named retry: the user's call." }, threadId);
  await kit.call("crew_ask_user", { question: "Log each retry?", options: ["Yes", "No"], issue: "WEB-1" }, threadId);
  await kit.startTurn(a2Thread);
  await kit.call("agent_handoff", DONE, a2Thread);
  await kit.idle(a2Thread, "Handed off.");
  await settled();

  const verdict = kit.store.latestHandoff(coordinatorId, agentIdSchema.parse("a2"))?.check?.verdict;
  const prompt = kit.thread(verdict?.state === "running" ? verdict.verifierThreadId : assert.fail("no verifier")).spawnedWith.prompt ?? assert.fail("no prompt");
  const decisions = prompt.split("\n\n## ").find((part) => part.startsWith("Decisions on WEB-1")) ?? assert.fail("no Decisions heading");
  assert.match(decisions, /^Decisions on WEB-1\n\nWhat the user and the regional manager decided about this issue: the decisions recorded on it, and the user's answers to the questions put to them\. They are part of the work, as its brief is: work that follows one is never a finding, and a must-fix that breaks one breaks a recorded decision\. A question not answered yet decides nothing\.\n\nOldest first; where two disagree, the later one wins\.\n\n/);
  // why each item by itself: two made in one millisecond keep no order between them.
  const items = decisions.split("\n").filter((line) => line.startsWith("- "));
  assert.equal(items.length, 3, "the two decisions about the work, and the question still open");
  for (const item of [/: asked the user \(d2\): Cap the backoff at five minutes\? They answered at [^\n]+: Yes$/, /: Keep the helper named retry: the user's call\.$/, /: asked the user \(d3\): Log each retry\? Not answered yet\.$/]) {
    assert.ok(items.some((line) => item.test(line)), `${item}: a question not answered yet is listed too, under an introduction that says it decides nothing`);
  }
  assert.doesNotMatch(decisions, /d1|One more round|failed verification/, "the question at the cap is no decision about the work");
});

test("a final check's first message gives its parent's brief and decisions, under a Decisions heading only when it has one, and ends with CREW.md whole", async () => {
  /** The first message of WEB-1's final check, its decision `decision` recorded on it first (null: none). */
  async function finalCheckPrompt(decision: string | null): Promise<string> {
    const { kit, threadId, coordinatorId } = await coordinating();
    writeCrew(kit, coordinatorId);
    const text = async (tool: string, input: object) => textOf(await kit.call(tool, input, threadId));
    await text("issue_create", { title: "Card vault", description: "Cards live in a vault.", brief: "Split into sub-issues.", doneCriteria: ["npm run vault-suite passes"], kind: "build" });
    await text("issue_create", { title: "Vault client", description: "A client.", brief: "Write it.", doneCriteria: ["npm test passes"], kind: "build", parent: "WEB-1" });
    if (decision !== null) await text("issue_update", { id: "WEB-1", decision });
    const builder = threadIn(await text("agent_start", { issue: "WEB-2" }));
    kit.github.prs.set(kit.thread(builder).environmentBranchName ?? assert.fail("no branch"), { number: 41, state: "MERGED", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
    kit.repo.origin.set("main", "b".repeat(40));
    kit.clock.now += 10 * 60_000;
    await kit.tick();
    const verdict = kit.store.finalChecks(coordinatorId, i1).at(-1)?.verdict;
    return kit.thread(verdict?.state === "running" ? verdict.verifierThreadId : assert.fail(`the final check is ${verdict?.state}`)).spawnedWith.prompt ?? assert.fail("no prompt");
  }

  const decided = await finalCheckPrompt("Use the hosted vault: the user's call.");
  assert.deepEqual(headingsOf(decided), ["# Final check of WEB-1: Card vault", "## The commit and the tree", "## Done-criteria", "## WEB-1, for context", "## WEB-1's brief, for context", "## Decisions on WEB-1", "## Rules", ...CREW_HEADINGS]);
  assert.equal(crewPartOf(decided), CREW_SECTION, "CREW.md, verbatim, under the heading agents and reviewers get");
  assert.doesNotMatch(decided, /crew_memory_read/);
  assert.match(decided, /## WEB-1's brief, for context\n\nSplit into sub-issues\.\n\n/);
  assert.match(decided, /\n- [^\n]+: Use the hosted vault: the user's call\.\n/);
  assert.deepEqual(headingsOf(await finalCheckPrompt(null)), ["# Final check of WEB-1: Card vault", "## The commit and the tree", "## Done-criteria", "## WEB-1, for context", "## WEB-1's brief, for context", "## Rules", ...CREW_HEADINGS], "no decisions, no heading");
});

const CREW_HEADINGS = ["## CREW.md: the rules every agent follows", "### Crew rules", "## Verifiers"];

const CAP_FINDING = { title: "The backoff never caps", file: "src/retry.ts", line: 42, severity: "must-fix", claim: "The backoff never caps." } as const;

/** WEB-1 after round 1, its review reporting CAP_FINDING, failed as the verifier anchored it and went back to the agent; then the agent's second done handoff, whose reviewer now runs. */
async function afterBlockedRound() {
  const agent = await withAgent();
  const { kit, check, handOff } = agent;
  kit.reviewers.reportAtOnce = false;
  const reviewer = (): string => {
    const review = check().review;
    return review.state === "running" ? review.reviewerThreadId : assert.fail(`the review is ${review.state}`);
  };
  await handOff();
  const first = reviewer();
  await kit.call("issue_review", { findings: [CAP_FINDING] }, first);
  await kit.idle(first, "Reviewed.");
  await settled();
  const verifierThreadId = agent.verifier();
  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, triage: [{ finding: 1, result: "anchored", anchor: "brief", reason: "It doubles with no ceiling." }] }, verifierThreadId)), /^Verdict recorded/);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();
  await handOff();
  return { ...agent, reviewer };
}

test("issue_verdict refuses an anchored finding the reviewer marked missed, with a safety anchor too, naming the downgrade that works; downgraded, the verdict passes", async () => {
  const { kit, row, verdict, verifier, reviewer } = await afterBlockedRound();
  const missed = { title: "A token is logged in plain text", file: "src/retry.ts", line: 3, severity: "must-fix", claim: "A token is logged in plain text.", origin: "missed" } as const;
  const threadId = reviewer();
  await kit.call("issue_review", { findings: [missed], earlier: [{ finding: 1, fixed: true, note: "Capped at 5 minutes." }] }, threadId);
  await kit.idle(threadId, "Reviewed.");
  await settled();

  const brief = kit.thread(verifier()).spawnedWith.prompt ?? assert.fail("no prompt");
  assert.match(
    brief,
    new RegExp(`A reviewer read the diff before you and claims these\\. It was asked to review only the change since round 1, the last round reviewed, at \`${HEAD}\`, in the files this branch changes; or, when that commit isn't in this environment, the whole diff, marking every finding new\\.`),
    "the scope it was given and its fallback, never which one it ran",
  );
  assert.match(brief, /A finding marked unfixed is one of round 1's blocking findings[^\n]*; one marked missed sits on code round 1 reviewed unchanged; every other one is new, on code changed since, or anywhere when it reviewed the whole diff/);
  assert.match(brief, /\n\n1\. A token is logged in plain text\n   `src\/retry\.ts:3` \(must-fix, missed\): A token is logged in plain text\.\n\nRound 1's blocking findings the reviewer answered fixed, for context; they are not yours to triage:\n\n- The backoff never caps\n {2}`src\/retry\.ts:42` \(must-fix\): The backoff never caps\.\n {2}The reviewer: Capped at 5 minutes\./);

  for (const anchor of ["safety", "criterion"]) {
    const refused = await kit.call("issue_verdict", { ...PASSES, triage: [{ finding: 1, result: "anchored", anchor, reason: "A secret leaks to the log." }] }, verifier());
    assert.ok(isRefusal(refused));
    assert.equal(
      textOf(refused),
      "issue_verdict is refused and nothing was saved: finding 1, the must-fix at `src/retry.ts:3`: a missed finding is never anchored, safety included, as it sits on code an earlier round reviewed unchanged: downgrade it to should-fix or nit.",
      anchor,
    );
    assert.equal(verdict().state, "running", "nothing was saved");
  }
  const verifierThreadId = verifier();
  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, triage: [{ finding: 1, result: "downgraded", to: "should-fix", reason: "Missed on round 1's code; logs a token." }] }, verifierThreadId)), /^Verdict recorded/);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();
  const stored = verdict();
  assert.deepEqual(stored.state === "returned" && stored.triage, [{ ...missed, result: "downgraded", to: "should-fix", reason: "Missed on round 1's code; logs a token." }]);
  assert.equal((await row()).lane, "in-review", "a missed finding never fails the verdict, whatever it breaks");
});

test("after a failed round, a round whose review was missed gives its verifier that round's blocking findings as unfixed, to triage each; anchoring one fails the verdict", async () => {
  const { kit, threadId, row, verdict, verifier, reviewer, opened } = await afterBlockedRound();
  await kit.idle(reviewer(), "Done reviewing."); // it ends its turn without issue_review
  await settled();

  const brief = kit.thread(verifier()).spawnedWith.prompt ?? assert.fail("no prompt");
  assert.match(
    brief,
    /## Round 1's blocking findings\n\nNo review was had: its reviewer ended its turn without reporting\. So each finding that failed round 1's verdict stands as unfixed until you check it here: triage every one in issue_verdict by its number\.[^\n]*\n\n1\. The backoff never caps\n   `src\/retry\.ts:42` \(must-fix, unfixed\): The backoff never caps\.\n/,
  );
  const skipped = await kit.call("issue_verdict", PASSES, verifier());
  assert.equal(
    textOf(skipped),
    "issue_verdict is refused and nothing was saved: triage every finding of the reviewer's; missing 1 of 1 to 1. The findings to triage, by number:\n\n1. The backoff never caps\n   `src/retry.ts:42` (must-fix, unfixed): The backoff never caps.",
    "a stalled reviewer drops no blocker, and a verifier whose first message said to pass [], as one started before this release, learns what to triage",
  );

  const verifierThreadId = verifier();
  assert.match(textOf(await kit.call("issue_verdict", { ...PASSES, triage: [{ finding: 1, result: "anchored", anchor: "brief", reason: "retry.ts:42 still doubles with no ceiling." }] }, verifierThreadId)), /^Verdict recorded/);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();
  const stored = verdict();
  assert.deepEqual(stored.state === "returned" && stored.triage, [{ ...CAP_FINDING, origin: "unfixed", result: "anchored", anchor: "brief", steps: null, reason: "retry.ts:42 still doubles with no ceiling." }]);
  const issue = await row();
  assert.deepEqual([issue.lane, issue.headline], ["needs-you", "✗ A must-fix review finding upheld after its fix round: Retries land with backoff"], "every criterion passed, and the unfixed blocker failed it");
  assert.match(
    textOf(await kit.call("crew_catch_up", {}, threadId)),
    /Review: no review was had, as its reviewer ended its turn without reporting, so the verifier triaged the 1 earlier blocking finding as unfixed; the verifier anchored 1, downgraded 0, confirmed 0 and rejected 0\. None of them went to the agent\.\n\n- The backoff never caps\n {2}`src\/retry\.ts:42` \(must-fix, unfixed\): The backoff never caps\.\n {2}Anchored, as it breaks a requirement the issue's brief states explicitly: retry\.ts:42 still doubles with no ceiling\./,
    "the manager reads the unfixed finding that failed it",
  );
  const round = (await opened()).rounds.at(-1) ?? assert.fail("no round");
  assert.deepEqual(round.round.review.state, "missed");
  assert.deepEqual(round.body.findings.map(({ origin, triage }) => [origin, triage?.result]), [["unfixed", "anchored"]], "its tab shows the unfixed finding under the missed review");
});

test("issue_verdict keeps each attachment it could copy in as the verdict's record, names each it couldn't under Not attached with why, and records the verdict either way", async () => {
  const { db, storage } = memoryStorage();
  const { kit, coordinatorId, handOff, verifier, verdict } = await withAgent({ storage });
  await handOff();
  const verifierThreadId = verifier();
  const evidence = `/storage/${verifierThreadId}/qa`;
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  kit.hostFiles.set(`${LOCAL_HOST}:${evidence}/round.png`, png);
  kit.hostFiles.set(`${LOCAL_HOST}:${evidence}/run.mp4`, Buffer.alloc(10 * 1024 * 1024 + 1));

  const attachments = [
    { path: `${evidence}/round.png`, about: "Criterion 1: the round open at 549px" },
    { path: `${evidence}/run.mp4`, about: "Criterion 2: the whole run" },
  ];
  const result = textOf(await kit.call("issue_verdict", { ...PASSES, attachments }, verifierThreadId));

  const stored = verdict();
  const kept = stored.state === "returned" ? stored.attachments : assert.fail(`the verdict is ${stored.state}`);
  assert.deepEqual(
    kept.map((attachment) => Object.keys(attachment).sort()),
    [["about", "id", "name", "size", "type"]],
  );
  assert.deepEqual(kept, [{ id: kept[0]?.id, name: "round.png", about: "Criterion 1: the round open at 549px", type: "image/png", size: 4 }], "only the file it could take, as its record");
  assert.deepEqual(kit.store.attachmentFile(coordinatorId, kept[0]?.id ?? assert.fail()), { name: "round.png", type: "image/png", bytes: png });
  assert.match(result, /^Verdict recorded: 2 of 2 criteria passed\./);
  assert.ok(result.endsWith(`Not attached, and recorded without it:\n- ${evidence}/run.mp4: it is over the 10 MB cap for one file; trim or compress it.`), result);

  // As a release before verdicts kept attachments stored it: none in its JSON at all.
  db.prepare("UPDATE checks SET verdict = json_remove(verdict, '$.attachments')").run();
  assert.doesNotMatch(z.object({ verdict: z.string() }).parse(db.prepare("SELECT verdict FROM checks").get()).verdict, /attachments/);
  const old = verdict();
  assert.deepEqual(old.state === "returned" ? old.attachments : assert.fail(`the verdict is ${old.state}`), []);
});
