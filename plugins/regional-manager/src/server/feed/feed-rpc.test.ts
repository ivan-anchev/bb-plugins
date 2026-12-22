import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { coordinatorContract, roundBodyKey } from "../../contract.ts";
import { agentIdSchema } from "../../model/agent/agent.ts";
import { handoffIdSchema, type NewHandoff } from "../../model/agent/handoff.ts";
import { attachmentIdSchema, type Copied, type CopiedAttachment } from "../../model/attachment.ts";
import { doneWhen, type Mark } from "../../model/feed/done-when.ts";
import { entrySchema } from "../../model/feed/entry.ts";
import { roundKeySchema } from "../../model/feed/round.ts";
import { issueIdSchema, type IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { CheckoutRead } from "../../model/verdict/checkout.ts";
import type { PrSnapshot } from "../../model/verdict/pr.ts";
import type { Store } from "../store/store.ts";
import { failOnMustFix, filedIssue, freshStore, MANAGER, newIssue, OTHER_MANAGER, passWithShouldFix, startAgent } from "../testing/test-store.ts";
import type { ListBb } from "../agents/threads.ts";
import { createFeedReader } from "./feed-reader.ts";
import { coordinating, failsVerification, startedAgent, toCap } from "../testing/flows.ts";
import { doorbellOf, ISSUE, isRefusal, issueIn, settled, textOf, threadIn, newSubmission } from "../testing/helpers.ts";
import { feedHandlers } from "./feed-rpc.ts";

const SHA = "a".repeat(40);
const CLEAN: CheckoutRead = { kind: "read", branch: "bb/retries", checkout: { headSha: SHA, changedFiles: [], changedFileCount: 0 } };
const CHECKOUT = { headSha: SHA, changedFiles: [], changedFileCount: 0 };
const MODEL = { providerId: "claude-code", model: "sonnet" };

/** bb's thread list as the reader asks it: every thread named, none deleted, as bb lists a live one. */
const bb: ListBb<{ id: string; deletedAt: number | null }> = {
  sdk: { threads: { list: async ({ threadIds }) => threadIds.map((id) => ({ id, deletedAt: null })) } },
};

/** What an agent attached: a screenshot and a log, as copy-in.ts copies them in, bytes and all, each with an id of its own. */
const attached = (): CopiedAttachment[] => [
  { id: attachmentIdSchema.parse(randomUUID()), name: "sheet.png", about: "Criterion 1: the sheet open", type: "image/png", size: 4, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
  { id: attachmentIdSchema.parse(randomUUID()), name: "e2e.log", about: "Full e2e run", type: "text/plain; charset=utf-8", size: 3, bytes: Buffer.from("ok\n") },
];

/** What a verifier attached: a screenshot, as copy-in.ts copies it in. */
const verified = (): CopiedAttachment[] => [
  { id: attachmentIdSchema.parse(randomUUID()), name: "round.png", about: "Criterion 1: the round open", type: "image/png", size: 4, bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
];

/** A done handoff of the issue's agent, reviewed with one finding, verified as failing with the verifier's `shots` attached, and sent back, as the plugin's own steps store them. */
function sentBack(store: Store, coordinatorId: CoordinatorId, issueId: IssueId, ticket: string, shots: CopiedAttachment[]): Copied<NewHandoff> {
  const agentId = startAgent(store, issueId, ticket, coordinatorId);
  const handoff: Copied<NewHandoff> = {
    id: handoffIdSchema.parse(randomUUID()),
    coordinatorId,
    issueId,
    agentId,
    at: 3_000,
    turnSeq: 1,
    summary: "Retries land",
    did: ["Added retries"],
    evidence: ["npm test → 12 pass"],
    concerns: [],
    deviations: [],
    findings: [],
    attachments: attached(),
    status: "done",
    delivery: { kind: "commit", headSha: SHA, prUrl: null },
  };
  const check = store.insertHandoff(handoff, CLEAN, null) ?? assert.fail("no check");
  const checker = (kind: "reviewer" | "verifier") => {
    store.insertCheckerTicket(`${kind}-${ticket}`, { kind, coordinatorId, issueId, checkId: check.id }, 3_100);
    store.bindTicket(`${kind}-${ticket}`, `thr_${kind}_${ticket}`, 1_000);
  };
  checker("reviewer");
  store.receiveReview(check.id, `thr_reviewer_${ticket}`, { findings: [...FINDINGS], earlier: [{ fixed: false, note: "Still uncapped at retry.ts:4." }] }, MODEL, 3_200);
  checker("verifier");
  const triage = TRIAGE;
  const criteria = [{ criterion: "npm test passes", result: "fail", shows: "Ran it.", evidence: "# fail 1" }] as const;
  store.receiveVerdict(check.id, { state: "returned", attachments: shots, verifierThreadId: `thr_verifier_${ticket}`, headSha: SHA, checkout: CHECKOUT, criteria: [...criteria], blocking: [], findings: [], model: MODEL, sameModel: false, triage: [...triage] }, 3_500);
  store.claimFixRound(check.id, { kind: "none" });
  store.settleReturned(check.id, { kind: "sent-back" }, 3_600, null);
  return handoff;
}

/** What a round's reviewer reported: an earlier must-fix it found unfixed, which the verifier anchors; a missed must-fix it downgrades; and a new nit it rejects. */
const FINDINGS = [
  { title: "No cap", file: "src/retry.ts", line: 4, severity: "must-fix", claim: "No cap.", origin: "unfixed" },
  { title: "The name says nothing", file: "src/retry.ts", line: 9, severity: "must-fix", claim: "The name says nothing.", origin: "missed" },
  { title: "Padding", file: "src/retry.css", line: null, severity: "nit", claim: "Padding.", origin: "new" },
] as const;
const TRIAGE = [
  { result: "anchored", anchor: "brief", steps: null, reason: "No cap in retry.ts; the brief says capped." },
  { result: "downgraded", to: "should-fix", reason: "Breaks none of the five." },
  { result: "rejected", reason: "Matches the row." },
] as const;

/** A question's context and an option's details as a manager writes them: Markdown with a table and a diagram. */
const CONTEXT = "Deliveries are lost on restart.\n\n```mermaid\nflowchart LR\n  webhook --> queue --> worker\n```";
const SQS_DETAILS = "Already deployed.\n\n| Cost | Risk |\n| --- | --- |\n| S | Low |";

/** WEB-2 with an entry of every kind, the status its round's outcome moved it to, and two after its edit, which says none; WEB-1 it depends on, WEB-3 depending on it; and another manager's handoff, the manager then removed. */
function seeded() {
  const { store } = freshStore();
  const dependency = filedIssue(store, MANAGER, newIssue(), 1_000).id;
  const issueId = filedIssue(store, MANAGER, newIssue({ dependsOn: [dependency] }), 1_000).id;
  filedIssue(store, MANAGER, newIssue({ dependsOn: [issueId] }), 1_000);
  const shots = verified();
  const handoff = sentBack(store, MANAGER, issueId, "agent-1", shots);
  const agentId = handoff.agentId;
  // why here: the move its verdict's going back made, observed after its outcome, as the watch logs it.
  store.observeStatuses(MANAGER, [{ issue: store.issue(MANAGER, issueId) ?? assert.fail("no issue"), status: "in-progress" }], 3_650);
  store.insertDecision(MANAGER, { question: "Which queue?", context: CONTEXT, details: null, options: [{ label: "SQS", details: SQS_DETAILS }, { label: "Redis", details: null }], recommended: "SQS", issueId }, [], 3_700);
  store.updateIssue(MANAGER, issueId, { decision: { text: "SQS: it is already deployed.", at: 3_800 } }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  const pr: PrSnapshot = { forge: "github", number: 7, url: "https://github.com/acme/webhooks/pull/7", state: "open", draft: false, review: "none", ci: "pending", headSha: SHA, failedChecks: [] };
  store.insertEvent(MANAGER, { kind: "pr", issueId, agentId, pr, changes: ["opened"] }, 3_900);
  store.insertEvent(MANAGER, { kind: "idle-without-handoff", issueId, agentId, lastAnswer: "Still on it.", voided: null }, 4_000);
  store.insertEvent(MANAGER, { kind: "unblocked", issueId, by: dependency, closedAs: "done" }, 4_100);
  store.endAgent({ coordinatorId: MANAGER, id: agentId, issueId }, "stopped", null, false, 4_200);
  store.updateIssue(MANAGER, issueId, { title: "Retries, capped" }, { requireUnheld: false, closes: new Map(), at: 4_300 });
  const asked = store.commentIssue(MANAGER, { issueId, author: { kind: "user" }, text: "Cap them at five?", replyTo: null, submission: null }, 4_350) ?? assert.fail("not posted");
  store.commentIssue(MANAGER, { issueId, author: { kind: "manager" }, text: "Yes, five.", replyTo: asked, submission: null }, 4_360);
  const issue = store.issue(MANAGER, issueId) ?? assert.fail("no issue");
  store.observeStatuses(MANAGER, [{ issue, status: "todo" }], 4_400);
  store.observeStatuses(MANAGER, [{ issue, status: "backlog" }], 4_500);

  const elsewhere = sentBack(store, OTHER_MANAGER, filedIssue(store, OTHER_MANAGER, newIssue(), 1_000).id, "agent-2", verified());
  store.removeCoordinator(OTHER_MANAGER);
  // why no inbox: these tests post nothing; posting is the harness's, below.
  const handlers = feedHandlers({ store, reader: createFeedReader(bb, store), inbox: { commentIssue: () => assert.fail("posted") } });
  return { handlers, issueId, handoff, shots, elsewhere };
}

const keysOf = (value: object) => Object.keys(value).sort();
/** The feed as the handler answers it: what the RPC sends. */
type Fed = Awaited<ReturnType<ReturnType<typeof feedHandlers>["issueFeed"]>>;
type FedEntry = Fed["entries"][number];
const byKind = (feed: Fed) => new Map(feed.entries.map((entry): [FedEntry["kind"], FedEntry] => [entry.kind, entry]));

/** The keys each entry kind sends: what its tab reads of it. */
const EXPECTED_KEYS: Record<FedEntry["kind"], string[]> = {
  created: ["at", "followUpOf", "kind"],
  logged: ["at", "event", "kind"],
  "agent-started": ["agentId", "at", "kind"],
  "agent-ended": ["agentId", "at", "how", "kind"],
  round: ["kind", "round"],
  decision: ["decision", "kind"],
  comment: ["comment", "kind"],
  pr: ["at", "changes", "kind", "pr"],
  thread: ["agentId", "at", "event", "kind"],
  "follow-up": ["at", "issueId", "kind", "when"],
  unblocked: ["at", "by", "kind"],
  moved: ["at", "kind", "status"],
};

test("an issue's feed sends exactly what its tab reads: its plan's text and relations, its agents' threads, and each entry kind's own fields", async () => {
  const { handlers, issueId } = seeded();
  const feed = await handlers.issueFeed({ coordinatorId: MANAGER, issueId });
  assert.deepStrictEqual(keysOf(feed), ["agents", "blocks", "brief", "dependsOn", "description", "doneCriteria", "entries"]);
  assert.deepStrictEqual([feed.dependsOn, feed.blocks, feed.agents], [["WEB-1"], ["WEB-3"], [{ id: "a1", threadId: "thr_agent-1", providerId: "codex", ended: { at: 4_200 } }]]);
  assert.deepStrictEqual(
    feed.entries.map(({ kind }) => kind),
    ["created", "agent-started", "round", "decision", "decision", "pr", "thread", "unblocked", "agent-ended", "logged", "comment", "comment", "moved", "moved"],
  );
  const entries = byKind(feed);
  assert.deepStrictEqual([...entries.keys()].sort(), keysOf(EXPECTED_KEYS).filter((kind) => kind !== "follow-up"), "an entry of every kind but a follow-up, which a pass files (the test below)");
  for (const [kind, entry] of entries) assert.deepStrictEqual(keysOf(entry), EXPECTED_KEYS[kind], kind);
  const pr = entries.get("pr");
  assert.deepStrictEqual(pr?.kind === "pr" ? pr.pr : null, { forge: "github", number: 7, url: "https://github.com/acme/webhooks/pull/7", state: "open", draft: false, ci: "pending", failedChecks: [] }, "a pr entry carries what its badge shows of the snapshot its moment found, never its review or head commit");
  const round = entries.get("round");
  assert.ok(round?.kind === "round");
  assert.deepStrictEqual(keysOf(round.round), ["by", "handed", "inFlight", "key", "number", "outcome", "review", "verdict"]);
  assert.deepStrictEqual(keysOf(round.round.review), ["downgraded", "findings", "held", "state", "step"], "its review counts the findings that held, the anchored and the downgraded one, and the downgraded");
  assert.deepStrictEqual(
    { by: round.round.by, handed: round.round.handed, review: round.round.review, verdict: round.round.verdict, outcome: round.round.outcome, inFlight: round.round.inFlight },
    {
      by: { kind: "agent", agentId: "a1", status: "done", summary: "Retries land" },
      handed: { at: 3_000, moved: null },
      review: { state: "reported", step: { at: 3_200, moved: null }, findings: 3, held: 2, downgraded: 1 },
      verdict: { outcome: { kind: "fail", by: "criteria" }, criteria: [{ criterion: "npm test passes", result: "fail", shows: "Ran it." }], fixRound: { round: 1, delivery: "sent" }, step: { at: 3_500, moved: null }, asked: null },
      outcome: { at: 3_600, moved: "in-progress" },
      inFlight: false,
    },
  );
  const asked = feed.entries.find((entry) => entry.kind === "decision" && entry.decision.kind === "asked");
  assert.ok(asked?.kind === "decision" && asked.decision.kind === "asked");
  assert.deepStrictEqual(keysOf(asked.decision), ["at", "cap", "context", "id", "kind", "options", "outcome", "question", "recommended"]);
  assert.deepStrictEqual(asked.decision.options.map(keysOf), [["details", "label"], ["details", "label"]], "each option is its label and its details, and nothing else");
  assert.deepStrictEqual(asked.decision, {
    kind: "asked",
    id: "d1",
    question: "Which queue?",
    context: CONTEXT,
    options: [{ label: "SQS", details: SQS_DETAILS }, { label: "Redis", details: null }],
    recommended: "SQS",
    at: 3_700,
    outcome: null,
    cap: null,
  });
  assert.deepStrictEqual(
    feed.entries.flatMap((entry) => (entry.kind === "comment" ? [entry.comment] : [])),
    [
      { id: "m1", issueId, at: 4_350, text: "Cap them at five?", replyTo: null, author: { kind: "user" } },
      { id: "m2", issueId, at: 4_360, text: "Yes, five.", replyTo: "m1", author: { kind: "manager" } },
    ],
  );
  assert.deepStrictEqual(feed.entries.slice(-5).filter(({ kind }) => kind !== "comment"), [
    { kind: "logged", at: 4_300, event: { kind: "edited", fields: ["title"] } },
    { kind: "moved", at: 4_400, status: "todo" },
    { kind: "moved", at: 4_500, status: "backlog" },
  ], "an edit says no status, so the moves after it are rows of their own");
  assert.deepStrictEqual(entries.get("pr"), { kind: "pr", at: 3_900, pr: { forge: "github", number: 7, url: "https://github.com/acme/webhooks/pull/7", state: "open", draft: false, ci: "pending", failedChecks: [] }, changes: ["opened"] }, "the pull request as its badge shows it, as the read that saw it opened found it");
  const thread = entries.get("thread");
  assert.deepStrictEqual(thread?.kind === "thread" && thread.event, { kind: "reported-back", lastAnswer: "Still on it." });
});

test("through the feed RPC, each issue's agents are exactly their id, their thread while bb has it, their provider and when they ended: a holder at work, an idle holder, a replaced one and its successor, one whose thread bb deleted, and none", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const REPORT = { summary: "Needs the staging key", did: ["Wrote the retry loop"], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], status: "blocked" };
  const handOff = async (agentThreadId: string) => {
    await kit.call("agent_handoff", REPORT, agentThreadId);
    await kit.idle(agentThreadId, "Handed off.");
    await settled();
  };
  const working = await startedAgent(kit, threadId);
  const idle = await startedAgent(kit, threadId, {}, { execution: { providerId: "codex", model: "gpt-default" } });
  await handOff(idle.agentThreadId);
  const replaced = await startedAgent(kit, threadId);
  await handOff(replaced.agentThreadId);
  kit.thread(threadId).status = "idle";
  const successor = threadIn(textOf(await kit.call("agent_start", { issue: replaced.issue }, threadId)));
  const deleted = await startedAgent(kit, threadId);
  kit.thread(deleted.agentThreadId).deletedAt = 9_000;
  const unstarted = issueIn(textOf(await kit.call("issue_create", ISSUE, threadId)));

  // why the RPC's own answer, unparsed: a parse would drop a key the payload must not carry.
  const agentsOf = async (issue: string) => (await kit.rpc.issueFeed({ coordinatorId, issueId: issueIdSchema.parse(issue) })).agents;
  const ended = kit.store.agent(coordinatorId, agentIdSchema.parse("a3"))?.ended ?? assert.fail("a3 never ended");
  assert.equal(ended.how, "replaced");
  assert.deepStrictEqual(await agentsOf(working.issue), [{ id: "a1", threadId: working.agentThreadId, providerId: "claude-code", ended: null }], "at work: it holds the issue");
  assert.deepStrictEqual(await agentsOf(idle.issue), [{ id: "a2", threadId: idle.agentThreadId, providerId: "codex", ended: null }], "idle after its handoff, it still holds it, on the provider it was started on");
  assert.deepStrictEqual(await agentsOf(replaced.issue), [
    { id: "a3", threadId: replaced.agentThreadId, providerId: "claude-code", ended: { at: ended.at } },
    { id: "a4", threadId: successor, providerId: "claude-code", ended: null },
  ]);
  assert.deepStrictEqual(await agentsOf(deleted.issue), [{ id: "a5", threadId: null, providerId: "claude-code", ended: null }], "bb deleted its thread: none to open");
  assert.deepStrictEqual(await agentsOf(unstarted), []);
});

test("an opened round's body sends its handoff, its verdict and the findings with their title, origin and triage, and what each does to the work, never the reviewer's earlier answers; a key of a removed manager, or none of a round, reads null beside it", async () => {
  const { handlers, issueId, handoff, shots, elsewhere } = seeded();
  const key = roundBodyKey(MANAGER, issueId, roundKeySchema.parse(`h-${handoff.id}`));
  const gone = roundBodyKey(OTHER_MANAGER, elsewhere.issueId, roundKeySchema.parse(`h-${elsewhere.id}`));
  const otherIssue = roundBodyKey(MANAGER, elsewhere.issueId, roundKeySchema.parse(`h-${handoff.id}`));
  // why this one: it passes a shape-only check (h- and 36 of [0-9a-f-]) but is no handoff id.
  const notAnId = `${MANAGER}/${issueId}/h-${"-".repeat(36)}`;
  const bodies = await handlers.roundBodies({ keys: [key, gone, otherIssue, "not a key", notAnId] });
  assert.deepStrictEqual(keysOf(bodies), [gone, key, otherIssue, "not a key", notAnId].sort());
  assert.deepStrictEqual([bodies[gone], bodies[otherIssue], bodies["not a key"], bodies[notAnId]], [null, null, null, null]);
  const body = bodies[key] ?? assert.fail("no body");
  assert.deepStrictEqual(keysOf(body), ["findings", "handoff", "reviewMissed", "verdict"], "no earlier key: the tab shows no earlier answers, though the review stored one");
  assert.equal(body.reviewMissed, null, "a review was had");
  const handed = body.handoff ?? assert.fail("no handoff");
  assert.deepStrictEqual(keysOf(handed), ["attachments", "concerns", "deviations", "did", "evidence", "findings", "report"], "no id, time, status or summary: the folded round has them");
  assert.deepStrictEqual(handed.attachments.map(keysOf), [["about", "id", "name", "size", "type"], ["about", "id", "name", "size", "type"]], "each attachment's record, never its bytes");
  assert.deepStrictEqual(
    handed.attachments,
    handoff.attachments.map(({ bytes: _bytes, ...record }) => record),
  );
  const verdict = body.verdict?.state === "returned" ? body.verdict : assert.fail("no returned verdict");
  assert.deepStrictEqual(keysOf(verdict), ["attachments", "blocking", "checkout", "criteria", "findings", "headSha", "sameModel", "settlement", "state", "verifierThreadId"]);
  assert.deepStrictEqual(verdict.attachments.map(keysOf), [["about", "id", "name", "size", "type"]], "the verifier's attachment's record, never its bytes");
  assert.deepStrictEqual(
    verdict.attachments,
    shots.map(({ bytes: _bytes, ...record }) => record),
  );
  assert.deepStrictEqual(body.findings.map(keysOf), [
    ["claim", "file", "line", "origin", "severity", "title", "triage"],
    ["claim", "file", "line", "origin", "severity", "title", "triage"],
    ["claim", "file", "line", "origin", "severity", "title", "triage"],
  ]);
  assert.deepStrictEqual(
    body.findings.map(({ triage }) => keysOf(triage ?? assert.fail("no triage"))),
    [["anchor", "effect", "reason", "result", "steps"], ["effect", "reason", "result", "to"], ["effect", "reason", "result"]],
    "an anchored finding names the anchor it meets and its steps, a downgraded one its new severity",
  );
  const EFFECTS = ["blocks", "follow-up", "rejected"];
  assert.deepStrictEqual(
    body.findings,
    FINDINGS.map((finding, i) => ({ ...finding, triage: { ...TRIAGE[i], effect: EFFECTS[i] } })),
  );
});

test("the feed of an issue the manager doesn't have, or of a manager not started, is refused", async () => {
  const { handlers } = seeded();
  await assert.rejects(async () => handlers.issueFeed({ coordinatorId: MANAGER, issueId: issueIdSchema.parse("WEB-9") }), /has no issue WEB-9/);
  await assert.rejects(async () => handlers.issueFeed({ coordinatorId: OTHER_MANAGER, issueId: issueIdSchema.parse("WEB-1") }), /no started regional manager/);
});

test("the user's comment, posted through commentIssue, answers only its id, wakes the regional manager, and its catch-up gives it whole with its issue and author", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const issueId = issueIdSchema.parse(issueIn(textOf(await kit.call("issue_create", ISSUE, threadId))));
  await kit.call("crew_catch_up", {}, threadId);
  kit.thread(threadId).status = "idle";
  const text = "Cap retries at five.\n\nAnd log each one.";

  // why the raw answer: the contract's parse would drop a key the handler added.
  const raw = await kit.rpc.commentIssue({ coordinatorId, issueId, text, replyTo: null, submission: newSubmission() });
  assert.deepStrictEqual(keysOf(raw), ["commentId"]);
  const posted = coordinatorContract.commentIssue.output.parse(raw);
  await settled();

  assert.deepStrictEqual(kit.doorbellsSent(threadId), [doorbellOf(`The user commented on ${issueId} "Add retries": ${posted.commentId}`)]);
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  const update = caughtUp.slice(caughtUp.indexOf("### "), caughtUp.indexOf("## Board"));
  assert.match(update, new RegExp(`^### The user commented on ${issueId} "Add retries": ${posted.commentId}\n\nAt [^\n]+ In their own words:\n\n${text.replaceAll("\n", "\\n")}\n\n`));
  assert.ok(update.includes(`Reply on the issue with issue_comment (issue "${issueId}", replyTo "${posted.commentId}")`), update);

  const feed = coordinatorContract.issueFeed.output.parse(await kit.rpc.issueFeed({ coordinatorId, issueId }));
  const entry = feed.entries.find((one) => one.kind === "comment") ?? assert.fail("no comment entry");
  assert.deepStrictEqual(keysOf(entry), ["comment", "kind"]);
  assert.ok(entry.kind === "comment");
  assert.deepStrictEqual(keysOf(entry.comment), ["at", "author", "id", "issueId", "replyTo", "text"]);
  assert.deepStrictEqual({ ...entry.comment, at: 0 }, { id: posted.commentId, issueId, at: 0, text, replyTo: null, author: { kind: "user" } });
});

test("a commentIssue retried with the same submission after its answer was lost answers the first comment's id, posts nothing more and wakes the manager once", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const issueId = issueIdSchema.parse(issueIn(textOf(await kit.call("issue_create", ISSUE, threadId))));
  await kit.call("crew_catch_up", {}, threadId);
  kit.thread(threadId).status = "idle";
  const input = { coordinatorId, issueId, text: "Cap retries at five.", replyTo: null, submission: newSubmission() };

  const first = await kit.rpc.commentIssue(input);
  const retry = await kit.rpc.commentIssue(input);
  assert.deepStrictEqual(retry, first);
  await settled();
  assert.deepStrictEqual(kit.store.commentsOf(coordinatorId, issueId).map(({ id }) => id), [first.commentId]);
  assert.deepStrictEqual(kit.doorbellsSent(threadId), [doorbellOf(`The user commented on ${issueId} "Add retries": ${first.commentId}`)]);
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.ok(caughtUp.includes("1 update since your last catch-up"), caughtUp.slice(0, 300));
});

test("a comment on an issue the manager doesn't have, or one of a manager not started, is refused, and nothing wakes it", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  kit.thread(threadId).status = "idle";
  await assert.rejects(async () => kit.rpc.commentIssue({ coordinatorId, issueId: issueIdSchema.parse("WEB-9"), text: "Hello?", replyTo: null, submission: newSubmission() }), /has no issue WEB-9/);
  await assert.rejects(async () => kit.rpc.commentIssue({ coordinatorId: OTHER_MANAGER, issueId: issueIdSchema.parse("WEB-1"), text: "Hello?", replyTo: null, submission: newSubmission() }), /no started regional manager/);
  await settled();
  assert.deepStrictEqual(kit.doorbellsSent(threadId), []);
});

test("the user's comment can answer a comment of the same issue; one naming no comment of it is refused, and nothing is posted", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const [one, two] = [issueIdSchema.parse(issueIn(textOf(await kit.call("issue_create", ISSUE, threadId)))), issueIdSchema.parse(issueIn(textOf(await kit.call("issue_create", ISSUE, threadId))))];
  const asked = coordinatorContract.commentIssue.output.parse(await kit.rpc.commentIssue({ coordinatorId, issueId: one, text: "Cap retries?", replyTo: null, submission: newSubmission() }));
  await kit.call("issue_comment", { issue: one, text: "At five?", replyTo: asked.commentId }, threadId);
  const answered = kit.store.commentsOf(coordinatorId, one).at(-1) ?? assert.fail("no reply");

  const reply = coordinatorContract.commentIssue.output.parse(await kit.rpc.commentIssue({ coordinatorId, issueId: one, text: "Yes, five.", replyTo: answered.id, submission: newSubmission() }));
  assert.equal(kit.store.comment(reply.commentId)?.replyTo, answered.id);
  await assert.rejects(async () => kit.rpc.commentIssue({ coordinatorId, issueId: two, text: "Elsewhere.", replyTo: answered.id, submission: newSubmission() }), new RegExp(`${answered.id} is no comment on ${two}, so nothing was posted`));
  assert.deepStrictEqual(kit.store.commentsOf(coordinatorId, two), []);
});

test("through the feed RPC, only the round whose failure asked at the cap names the question, every other round's verdict names none, and the question carries its count", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
  // why the RPC's own answer, unparsed: a parse would drop a key the payload must not carry.
  const feed = await kit.rpc.issueFeed({ coordinatorId, issueId: issueIdSchema.parse(issue) });
  const rounds = feed.entries.flatMap((entry) => (entry.kind === "round" ? [entry.round] : []));
  assert.deepEqual(rounds.map(({ number, by }) => [number, by.kind === "agent" ? by.agentId : null]), [[1, "a1"], [2, "a1"], [3, "a2"]], "three rounds, the third by another agent");
  const verdicts = rounds.map(({ verdict }) => verdict ?? assert.fail("no verdict"));
  for (const verdict of verdicts) assert.deepStrictEqual(keysOf(verdict), ["asked", "criteria", "fixRound", "outcome", "step"]);
  assert.deepStrictEqual(verdicts.map(({ asked }) => asked), [null, null, "d1"]);
  const decision = feed.entries.find((entry) => entry.kind === "decision");
  assert.ok(decision?.kind === "decision" && decision.decision.kind === "asked" && decision.decision.id === "d1", "the question shows as the issue's decision entry");
  assert.deepStrictEqual(keysOf(decision), ["decision", "kind"]);
  assert.deepStrictEqual(keysOf(decision.decision), ["at", "cap", "context", "id", "kind", "options", "outcome", "question", "recommended"]);
  assert.equal(decision.decision.cap, 3, "the count it was asked at, which tells it from a question the regional manager asked");
  assert.equal(decision.decision.recommended, null, "the plugin's own question recommends no option");
});

test("through the feed RPC, each round's verdict carries the words it judged, and a criterion the manager reworded after round 1 shows round 1's verdict as one on its earlier words, while one inserted mid-list, however alike its words, shows none, nor does the criterion below it take another's", async () => {
  const retry = "Retry a failed webhook delivery with exponential backoff";
  const longer = "Use progressively longer delays when retrying webhooks";
  const logged = "Log each failed webhook delivery with exponential backoff";
  const tests = "npm test passes";
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId, { doneCriteria: [retry, tests] });
  await failsVerification(kit, coordinatorId, agentThreadId);
  assert.ok(!isRefusal(await kit.call("issue_update", { id: issue, doneCriteria: [longer, logged, tests], reworded: [{ was: 1, now: 1 }] }, threadId)));
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, threadIn(textOf(await kit.call("agent_start", { issue }, threadId))));

  // why the RPC's own answer, unparsed: a parse would drop a key the payload must not carry.
  const feed = await kit.rpc.issueFeed({ coordinatorId, issueId: issueIdSchema.parse(issue) });
  const rounds = feed.entries.flatMap((entry) => (entry.kind === "round" ? [entry.round] : []));
  const judged = rounds.map(({ verdict }) => (verdict ?? assert.fail("no verdict")).criteria);
  assert.deepStrictEqual(judged[0], [
    { criterion: retry, result: "fail", shows: "Ran it." },
    { criterion: tests, result: "pass", shows: "Ran it." },
  ], "round 1 carries the words it was given, each with its result and its one line, never its evidence");
  assert.deepStrictEqual(judged.slice(1).map((criteria) => criteria.map(({ criterion }) => criterion)), [[longer, logged, tests], [longer, logged, tests]]);
  assert.deepStrictEqual(
    feed.entries.flatMap((entry) => (entry.kind === "logged" ? [entry.event] : [])),
    [{ kind: "edited", fields: ["criteria"] }, { kind: "reworded", was: retry, now: longer }],
    "the rewording is logged with the edit, by its words",
  );

  // why parsed here: the tab reads the feed through the contract's schema, which brands each round's key.
  const { columns, rows } = doneWhen(feed.doneCriteria, feed.entries.map((entry) => entrySchema.parse(entry)));
  const said = (mark: Mark) => (mark.kind === "judged" ? [mark.words, mark.judged.criterion, mark.judged.result] : mark.kind);
  assert.deepStrictEqual(columns.map(({ number }) => number), [1, 2, 3]);
  assert.deepStrictEqual(
    rows.map(({ criterion, marks }) => [criterion, marks.map(said)]),
    [
      [longer, [["earlier", retry, "fail"], ["these", longer, "fail"], ["these", longer, "fail"]]],
      [logged, ["unjudged", ["these", logged, "pass"], ["these", logged, "pass"]]],
      [tests, [["these", tests, "pass"], ["these", tests, "pass"], ["these", tests, "pass"]]],
    ],
    "round 1's failure stays on the reworded criterion; the inserted one shares most of the old words and still shows none, and by place it would show the tests' pass",
  );
});

test("criteria edited with no rewording named show no verdict on other words, and a rewording that isn't one is refused, changing nothing", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId, { doneCriteria: ["Retries back off", "npm test passes"] });
  await failsVerification(kit, coordinatorId, agentThreadId);
  const kept = await kit.call("issue_update", { id: issue, doneCriteria: ["Retries back off", "npm test passes", "Lint is clean"], reworded: [{ was: 1, now: 1 }] }, threadId);
  assert.ok(isRefusal(kept));
  assert.match(textOf(kept), /Criterion 1's words are still a criterion, so it wasn't reworded/);
  assert.ok(isRefusal(await kit.call("issue_update", { id: issue, doneCriteria: ["Retries back off, capped"], reworded: [{ was: 3, now: 1 }] }, threadId)));
  assert.ok(!isRefusal(await kit.call("issue_update", { id: issue, doneCriteria: ["Retries back off, capped at 60s", "npm test passes"] }, threadId)));

  const feed = await kit.rpc.issueFeed({ coordinatorId, issueId: issueIdSchema.parse(issue) });
  assert.deepStrictEqual(feed.entries.flatMap((entry) => (entry.kind === "logged" ? [entry.event] : [])), [{ kind: "edited", fields: ["criteria"] }], "the refused edits wrote nothing");
  const { rows } = doneWhen(feed.doneCriteria, feed.entries.map((entry) => entrySchema.parse(entry)));
  assert.deepStrictEqual(rows.map(({ marks }) => marks.map(({ kind }) => kind)), [["unjudged"], ["judged"]], "unnamed, the new words start with no verdict");
});

test("the feed of an issue whose pass filed a follow-up sends one follow-up entry naming it, at when it was filed, with exactly its keys; the follow-up's own feed begins filed as its follow-up", async () => {
  const { store } = freshStore();
  const origin = filedIssue(store, MANAGER, newIssue(), 1_000).id;
  passWithShouldFix(store, origin, startAgent(store, origin, "agent-1"), 1, 3_000);
  const handlers = feedHandlers({ store, reader: createFeedReader(bb, store), inbox: { commentIssue: () => assert.fail("posted") } });

  const feed = await handlers.issueFeed({ coordinatorId: MANAGER, issueId: origin });
  const followUps = feed.entries.filter(({ kind }) => kind === "follow-up");
  assert.deepStrictEqual(followUps, [{ kind: "follow-up", at: 3_000, issueId: "WEB-2", when: "passed" }]);
  assert.deepStrictEqual(keysOf(followUps[0] ?? assert.fail("no follow-up entry")), EXPECTED_KEYS["follow-up"]);
  const followUp = await handlers.issueFeed({ coordinatorId: MANAGER, issueId: issueIdSchema.parse("WEB-2") });
  assert.deepStrictEqual(followUp.entries, [{ kind: "created", at: 3_000, followUpOf: { issueId: "WEB-1", when: "passed" } }], "the follow-up's own feed names its origin as it begins");
  assert.match(followUp.brief ?? "", /- Round 1: Log each retry\n {2}`src\/retry\.ts:10` \(should-fix\): Log each retry\.\n {2}The verifier: Confirmed\. Nobody sees a retry\./, "its tab gets the brief that lists the finding, its round and the verifier's reason");
  const own = feed.entries.find(({ kind }) => kind === "created");
  assert.deepStrictEqual(own, { kind: "created", at: 1_000, followUpOf: null });
});

test("the feed of an issue accepted as it is sends the manager's accept as a logged line and its follow-up entry filed on the accept, with exactly their keys; the follow-up's own feed begins filed on that accept", async () => {
  const { store } = freshStore();
  const origin = filedIssue(store, MANAGER, newIssue(), 1_000).id;
  const failed = failOnMustFix(store, origin, startAgent(store, origin, "agent-1"), 1, 2_000);
  const accepted = store.updateIssue(MANAGER, origin, { decision: { text: "Criteria pass; the cap is polish.", at: 3_000 }, accept: failed.id }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  assert.ok("issue" in accepted, JSON.stringify(accepted));
  const handlers = feedHandlers({ store, reader: createFeedReader(bb, store), inbox: { commentIssue: () => assert.fail("posted") } });

  const { entries } = await handlers.issueFeed({ coordinatorId: MANAGER, issueId: origin });
  const logged = entries.filter((entry) => entry.kind === "logged");
  assert.deepStrictEqual(logged, [{ kind: "logged", at: 3_000, event: { kind: "accepted" } }]);
  assert.deepStrictEqual(keysOf(logged[0] ?? assert.fail("no accept")), EXPECTED_KEYS.logged);
  const followUps = entries.filter(({ kind }) => kind === "follow-up");
  assert.deepStrictEqual(followUps, [{ kind: "follow-up", at: 3_000, issueId: "WEB-2", when: "accepted" }]);
  assert.deepStrictEqual(keysOf(followUps[0] ?? assert.fail("no follow-up entry")), EXPECTED_KEYS["follow-up"]);
  const followUp = await handlers.issueFeed({ coordinatorId: MANAGER, issueId: issueIdSchema.parse("WEB-2") });
  assert.deepStrictEqual(followUp.entries, [{ kind: "created", at: 3_000, followUpOf: { issueId: "WEB-1", when: "accepted" } }]);
});
