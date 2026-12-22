import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxEvent } from "../../../model/inbox/inbox-event.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import type { IssueStatus } from "../../../model/issue/status.ts";
import { HEAD } from "../../testing/fake-bb/environments.ts";
import { coordinating, startedAgent } from "../../testing/flows.ts";
import { settled, textOf } from "../../testing/helpers.ts";

const DONE = { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD };
const PASS = { criteria: [{ criterion: 1, result: "pass", shows: "Ran it.", evidence: "# pass 1" }], findings: [], triage: [] };
const NEXT = "fedcba9876543210fedcba9876543210fedcba98";

async function holding() {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  kit.thread(threadId).status = "idle";
  const row = async () => (await kit.rpc.board({ coordinatorId })).issues[0] ?? assert.fail("no issue on the board");
  return { kit, threadId, coordinatorId, agentThreadId, row, doorbells: () => kit.doorbellsSent(threadId) };
}

test("an agent that goes idle without a handoff is announced, its last answer only in crew_catch_up", async () => {
  const { kit, threadId, agentThreadId, doorbells, row } = await holding();
  await kit.idle(agentThreadId, "I stopped halfway: the staging key is missing.");
  await settled();

  assert.deepEqual(doorbells().map((text) => text.split("\n")[1]), [`- WEB-1 "Add retries" (a1) ended its turn without a handoff`]);
  assert.doesNotMatch(doorbells().join("\n"), /staging key/);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /### WEB-1 "Add retries" \(a1\) ended its turn without a handoff\n\nAt [^\n]+ Its last answer, in its own words:\n\nI stopped halfway: the staging key is missing\./);
  assert.deepEqual([(await row()).status, (await row()).headline], ["in-progress", "Its turn ended without a handoff"]);
});

test("an agent whose turn ends after its blocked handoff is not announced as stopping without one", async () => {
  const { kit, coordinatorId, agentThreadId, doorbells } = await holding();
  await kit.call("agent_handoff", { ...DONE, status: "blocked" }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  await settled();

  assert.equal(doorbells().length, 1);
  assert.deepEqual(kit.store.unannounced(coordinatorId), []);
  assert.match(doorbells()[0] ?? "", /handed off: blocked/);
});

test("a done handoff places the issue while the turn it was made in still runs, never In progress", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  kit.reviewers.reportAtOnce = false;
  const row = async () => (await kit.rpc.board({ coordinatorId })).issues[0] ?? assert.fail("no issue on the board");

  await kit.call("agent_handoff", DONE, agentThreadId);
  assert.equal(kit.thread(agentThreadId).status, "active", "its turn still runs");
  assert.deepEqual([(await row()).status, (await row()).headline], ["reviewing", "Reviewing: Retries land with backoff"]);
  kit.thread(agentThreadId).status = "stopping";
  await kit.threadNow(agentThreadId);
  assert.deepEqual([(await row()).status, (await row()).headline], ["reviewing", "Reviewing: Retries land with backoff"], "while it stops");
  await kit.idle(agentThreadId, "Handed off.");
  assert.equal((await row()).status, "reviewing", "after it ends");
});

type Stage = Extract<IssueStatus, "reviewing" | "verifying" | "in-review">;

async function handedOff(stage: Stage) {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  kit.thread(threadId).status = "idle";
  kit.reviewers.reportAtOnce = stage !== "reviewing";
  await kit.call("agent_handoff", DONE, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  const check = () => kit.store.latestHandoff(coordinatorId, a1())?.check ?? assert.fail("no check");
  const a1 = () => kit.store.agents(coordinatorId)[0]?.id ?? assert.fail("no agent");
  if (stage === "in-review") {
    const { verdict } = check();
    const verifierThreadId = verdict.state === "running" ? verdict.verifierThreadId : assert.fail(`the verdict is ${verdict.state}`);
    await kit.call("issue_verdict", PASS, verifierThreadId);
    await kit.idle(verifierThreadId, "Verdict returned.");
  }
  const row = async () => (await kit.rpc.board({ coordinatorId })).issues[0] ?? assert.fail("no issue on the board");
  const events = (kind: InboxEvent["kind"]) => kit.store.unread(coordinatorId).filter(({ event }) => event.kind === kind);
  assert.equal((await row()).status, stage, `WEB-1 reads ${stage} before the later turn`);
  return { kit, threadId, coordinatorId, issue, agentThreadId, check, row, events, environmentId: kit.environment(agentThreadId) };
}

for (const stage of ["reviewing", "verifying", "in-review"] as const) {
  test(`a later turn on the handed-off commit and a clean tree reads In progress while it runs, then ${stage} again with the same check, nothing checked anew, and tells nobody`, async () => {
    const { kit, threadId, coordinatorId, issue, agentThreadId, check, row, events } = await handedOff(stage);
    const doorbells = kit.doorbellsSent(threadId).length;
    const checked = () => kit.store.record(coordinatorId, issueIdSchema.parse(issue)).flatMap(({ check }) => (check === null ? [] : [check.id]));
    const before = { checks: checked(), verdict: check().verdict, review: check().review, threads: kit.spawned() };

    await kit.startTurn(agentThreadId);
    assert.deepEqual([(await row()).status, (await row()).headline], ["in-progress", "Working"], "while the turn runs");
    await kit.idle(agentThreadId, "Answered the user's question.");
    await settled();
    await kit.tick();

    const a1 = kit.store.agents(coordinatorId)[0]?.id ?? assert.fail("no agent");
    assert.equal(kit.store.latestHandoff(coordinatorId, a1)?.handoff.standsThrough, kit.thread(agentThreadId).turns.at(-1), "judged to stand through the later turn");
    assert.equal((await row()).status, stage, "after the turn ends");
    assert.deepEqual({ checks: checked(), verdict: check().verdict, review: check().review, threads: kit.spawned() }, before, "the same check, no new one, and no reviewer or verifier spawned");
    assert.deepEqual(events("idle-without-handoff"), []);
    assert.equal(kit.doorbellsSent(threadId).length, doorbells, "no doorbell rang");
  });
}

test("a later run reads In progress by its thread's state before bb writes its turn's start: starting, active or stopping", async () => {
  const { kit, agentThreadId, row } = await handedOff("in-review");
  const turns = kit.thread(agentThreadId).turns.length;
  const cases = [
    ["starting", "Starting"],
    ["active", "Working"],
    ["stopping", "Stopping"],
  ] as const;

  for (const [status, headline] of cases) {
    kit.thread(agentThreadId).status = status;
    await kit.threadNow(agentThreadId);
    assert.deepEqual([(await row()).status, (await row()).headline], ["in-progress", headline], status);
  }
  assert.equal(kit.thread(agentThreadId).turns.length, turns, "no turn started");
  kit.thread(agentThreadId).status = "idle";
  assert.equal((await row()).status, "in-review");
});

test("a later turn that commits, with no new handoff, ends the done handoff: In progress, the manager told why, and the queued check superseded", async () => {
  const { kit, threadId, agentThreadId, check, row, events } = await handedOff("reviewing");
  assert.equal(check().verdict.state, "queued");

  await kit.startTurn(agentThreadId);
  assert.deepEqual([(await row()).status, (await row()).headline], ["in-progress", "Working"], "while the turn runs");
  kit.commit(agentThreadId, NEXT);
  await kit.idle(agentThreadId, "Pushed a fix for the flaky test.");
  await settled();

  assert.deepEqual([(await row()).status, (await row()).headline], ["in-progress", "Its turn ended without a handoff"]);
  assert.equal(events("idle-without-handoff").length, 1);
  assert.equal(check().verdict.state, "superseded");
  const update = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(update, /ended its turn without a handoff\n\nAt [^\n]+ Its done handoff no longer stands: HEAD was fedcba9876543210fedcba9876543210fedcba98, not the claimed 0123456789abcdef0123456789abcdef01234567\. Its check, if one was still to come, was dropped/);
  assert.match(update, /Its last answer, in its own words:\n\nPushed a fix for the flaky test\./);
});

test("a later turn that leaves files uncommitted, with no new handoff, ends the done handoff: In progress, the manager told why, and the running check superseded", async () => {
  const { kit, threadId, agentThreadId, check, row, events, environmentId } = await handedOff("verifying");
  assert.equal(check().verdict.state, "running");

  await kit.startTurn(agentThreadId);
  kit.git.changedFiles.set(environmentId, 2);
  await kit.idle(agentThreadId, "Started on the cleanup.");
  await settled();

  assert.deepEqual([(await row()).status, (await row()).headline], ["in-progress", "Its turn ended without a handoff"]);
  assert.equal(events("idle-without-handoff").length, 1);
  assert.equal(check().verdict.state, "superseded");
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Its done handoff no longer stands: the working tree had 2 changed files: \?\? scratch-1\.txt, \?\? scratch-2\.txt\. Its check/);
});

test("a later turn whose end the plugin never heard of is judged by the tick: the handoff stands through it, and nothing is announced", async () => {
  const { kit, coordinatorId, threadId, agentThreadId, row } = await handedOff("in-review");
  const before = kit.store.unannounced(coordinatorId).length;
  const doorbells = kit.doorbellsSent(threadId).length;
  const standsThrough = () => kit.store.latestHandoff(coordinatorId, kit.store.agents(coordinatorId)[0]?.id ?? assert.fail("no agent"))?.handoff.standsThrough;
  const handedTurn = standsThrough();

  await kit.startTurn(agentThreadId);
  kit.thread(agentThreadId).status = "idle";
  const later = kit.thread(agentThreadId).turns.at(-1) ?? assert.fail("no turn");
  assert.notEqual(later, handedTurn);
  await kit.tick();
  await settled();

  assert.equal(standsThrough(), later);
  assert.equal((await row()).status, "in-review");
  assert.equal(kit.store.unannounced(coordinatorId).length, before);
  assert.equal(kit.doorbellsSent(threadId).length, doorbells, "no doorbell rang");
});

test("the manager's errand to an agent whose done handoff stands, ended with its code unchanged, reaches the manager once as the agent's answer, the issue as it was", async () => {
  const { kit, threadId, agentThreadId, row, events } = await handedOff("in-review");

  assert.equal(textOf(await kit.call("agent_message", { agent: "a1", text: "Put the rollout notes in the PR description." }, threadId)), "Sent to a1.");
  assert.equal((await row()).status, "in-progress", "while the errand runs");
  await kit.idle(agentThreadId, "Added the rollout notes to the PR description.");
  await settled();
  await kit.tick();

  assert.equal((await row()).status, "in-review");
  assert.deepEqual(events("idle-without-handoff"), []);
  assert.equal(events("answered").length, 1);
  assert.match(kit.doorbellsSent(threadId).at(-1) ?? "", /WEB-1 "Add retries" \(a1\) answered your message/);
  const update = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(update, /### WEB-1 "Add retries" \(a1\) answered your message\n\nAt [^\n]+ It ended the turn your message started with the commit of its done handoff checked out on a clean tree, so that handoff still stands/);
  assert.match(update, /Its last answer, in its own words:\n\nAdded the rollout notes to the PR description\./);
  assert.doesNotMatch(update, /ended its turn without a handoff/);
});

test("the same unchanged turn asked for by another thread's message tells the manager nothing", async () => {
  const { kit, threadId, agentThreadId, check, row, events } = await handedOff("in-review");
  const doorbells = kit.doorbellsSent(threadId).length;
  const { verdict } = check();
  const verifierThreadId = verdict.state === "returned" ? verdict.verifierThreadId : assert.fail(`the verdict is ${verdict.state}`);

  await kit.messagedBy(agentThreadId, verifierThreadId, "One more thing about the backoff.");
  await kit.idle(agentThreadId, "Noted.");
  await settled();

  assert.equal((await row()).status, "in-review");
  assert.deepEqual([events("answered"), events("idle-without-handoff")], [[], []]);
  assert.equal(kit.doorbellsSent(threadId).length, doorbells, "no doorbell rang");
});

test("an errand whose end went unheard across a reload is told when agent_stop judges it first, with the errand's own answer, and WEB-1 stays In review", async () => {
  const { kit, threadId, agentThreadId, row, events } = await handedOff("in-review");
  await kit.call("agent_message", { agent: "a1", text: "Rerun the flaky CI job." }, threadId);
  kit.endsUnheard(agentThreadId, "Reran the flaky CI job: run 812 passes.");
  kit.reload();

  assert.match(textOf(await kit.call("agent_stop", { agent: "a1" }, threadId)), /^a1 is stopped; it no longer holds WEB-1\./);
  await kit.tick();
  await settled();
  assert.deepEqual(
    events("answered").map(({ event }) => event.kind === "answered" && event.lastAnswer),
    ["Reran the flaky CI job: run 812 passes."],
    "the errand's own answer, as bb holds it for that turn",
  );
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /answered your message\n\n[^]*Its last answer, in its own words:\n\nReran the flaky CI job: run 812 passes\./);
  assert.deepEqual([(await row()).status, events("returned-to-todo"), events("idle-without-handoff")], ["in-review", [], []]);
});

test("the manager's errand stopped before the agent answered reaches the manager as ended without an answer, never as answered", async () => {
  const { kit, threadId, agentThreadId, row, events } = await handedOff("in-review");
  await kit.call("agent_message", { agent: "a1", text: "Put the rollout notes in the PR description." }, threadId);
  await kit.idle(agentThreadId, null);
  await settled();

  assert.equal(events("answered").length, 1);
  assert.match(kit.doorbellsSent(threadId).at(-1) ?? "", /WEB-1 "Add retries" \(a1\) ended the turn your message started without an answer$/);
  const update = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(update, /### WEB-1 "Add retries" \(a1\) ended the turn your message started without an answer\n\nAt [^\n]+ bb holds no answer of its for that turn, as when a turn is stopped before the agent answers\. It ended that turn with the commit of its done handoff checked out on a clean tree, so that handoff still stands/);
  assert.doesNotMatch(`${update}\n${kit.doorbellsSent(threadId).join("\n")}`, /answered your message|It gave no answer/);
  assert.equal((await row()).status, "in-review");
});

test("an errand whose end went unheard, then another thread's turn, tells the manager nothing: never that turn's answer as the errand's", async () => {
  const { kit, threadId, agentThreadId, check, row, events } = await handedOff("in-review");
  const { verdict } = check();
  const verifierThreadId = verdict.state === "returned" ? verdict.verifierThreadId : assert.fail(`the verdict is ${verdict.state}`);
  await kit.call("agent_message", { agent: "a1", text: "Rerun the flaky CI job." }, threadId);
  kit.thread(agentThreadId).status = "idle";
  kit.reload();

  await kit.messagedBy(agentThreadId, verifierThreadId, "One more thing about the backoff.");
  await kit.idle(agentThreadId, "An answer to the verifier, not to the manager.");
  await settled();
  assert.deepEqual([events("answered"), events("idle-without-handoff")], [[], []]);
  assert.equal((await row()).status, "in-review");
});

test("a message from the manager's thread that agent_message didn't send, as its own bb thread tell, tells the manager nothing", async () => {
  const { kit, threadId, agentThreadId, row, events } = await handedOff("in-review");
  const doorbells = kit.doorbellsSent(threadId).length;

  await kit.messagedBy(agentThreadId, threadId, "A message the manager's thread sent itself.");
  await kit.idle(agentThreadId, "Noted.");
  await settled();
  assert.deepEqual([events("answered"), events("idle-without-handoff")], [[], []]);
  assert.deepEqual([(await row()).status, kit.doorbellsSent(threadId).length], ["in-review", doorbells]);
});

test("the tick reads the handoffs only of agents that still hold an issue, not of the many on closed issues, and still raises every notice: a done handoff voided by an unheard turn, the manager's errand answered in an unheard turn, and an agent that ended its turn without one", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const agentOf = (agentThreadId: string) => kit.store.agents(coordinatorId).find((agent) => agent.threadId === agentThreadId)?.id ?? assert.fail(`no agent in ${agentThreadId}`);
  for (let finished = 0; finished < 10; finished++) {
    const { issue, agentThreadId } = await startedAgent(kit, threadId);
    if (finished % 2 === 0) await kit.call("agent_handoff", { ...DONE, status: "blocked" }, agentThreadId);
    await kit.call("agent_stop", { agent: agentOf(agentThreadId) }, threadId);
    await kit.call("issue_update", { id: issue, status: "canceled" }, threadId);
  }
  const handedOff = async () => {
    const { agentThreadId } = await startedAgent(kit, threadId);
    await kit.call("agent_handoff", DONE, agentThreadId);
    await kit.idle(agentThreadId, "Handed off.");
    return agentThreadId;
  };
  const committed = await handedOff();
  await kit.startTurn(committed);
  const clean = await handedOff();
  await kit.call("agent_message", { agent: agentOf(clean), text: "Put the rollout notes in the PR description." }, threadId);
  const { agentThreadId: silent } = await startedAgent(kit, threadId);
  await settled();
  kit.commit(committed, NEXT);
  kit.endsUnheard(committed, "Pushed a fix for the flaky test.");
  kit.endsUnheard(clean, "Added the rollout notes to the PR description.");
  await kit.idle(silent, "I stopped halfway: the staging key is missing.");
  await settled();

  const told = () =>
    kit.store.unread(coordinatorId).flatMap(({ event }) => {
      if (event.kind === "answered") return [`${event.agentId} answered: ${event.lastAnswer}`];
      return event.kind === "idle-without-handoff" ? [`${event.agentId}${event.voided === null ? "" : " voided"}`] : [];
    });
  const toldBefore = told();
  assert.ok(toldBefore.includes(agentOf(silent)), "the agent that ended its turn without a handoff is told before the tick");
  const latestHandoff = kit.store.latestHandoff;
  const read = new Set<string>();
  kit.store.latestHandoff = (coordinator, agentId) => {
    read.add(agentId);
    return latestHandoff(coordinator, agentId);
  };
  await kit.tick();
  kit.store.latestHandoff = latestHandoff;

  assert.equal(kit.store.agents(coordinatorId).length, 13);
  assert.deepEqual([...read].sort(), [agentOf(committed), agentOf(clean), agentOf(silent)].sort(), "only the three agents that still hold an issue");
  assert.deepEqual(
    told().sort(),
    [...toldBefore, `${agentOf(committed)} voided`, `${agentOf(clean)} answered: Added the rollout notes to the PR description.`].sort(),
    "the tick tells the voided handoff and the errand's answer once each, and the turn without a handoff not again",
  );
  assert.equal(kit.store.latestHandoff(coordinatorId, agentOf(clean))?.handoff.standsThrough, kit.thread(clean).turns.at(-1), "the clean turn is judged to keep its handoff standing");
});
