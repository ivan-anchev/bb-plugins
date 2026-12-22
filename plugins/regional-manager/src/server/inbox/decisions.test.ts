import assert from "node:assert/strict";
import { test } from "node:test";
import { needsYouBadge } from "../../app/needs-you-label.ts";
import { boardTag, coordinatorContract, issueTag } from "../../contract.ts";
import { boardGroups, laneOf } from "../../model/board/board-groups.ts";
import { answerOf, decisionIdSchema } from "../../model/decision.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { memoryStorage } from "../testing/memory-storage.ts";
import { askedOnNoIssue } from "../testing/test-store.ts";
import { HEAD } from "../testing/fake-bb/environments.ts";
import { coordinating, failsVerification, startedAgent, toCap, holdingThreadLists } from "../testing/flows.ts";
import { doorbellOf, newSubmission, isRefusal, ISSUE, settled, textOf, threadIn, turnsUntil } from "../testing/helpers.ts";

const QUESTION = "Target main or release/2?";
const d1 = decisionIdSchema.parse("d1");

/** The board as the app reads it: bb parses each RPC's result with its contract. */
async function boardOf(kit: Awaited<ReturnType<typeof coordinating>>["kit"], coordinatorId: CoordinatorId) {
  return coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId }));
}

/**
 * A Coordinator that asked the user QUESTION with two options before crew_ask_user required an
 * issue, so it names none, its thread idle so a doorbell starts a turn.
 */
async function asked() {
  const { storage } = memoryStorage();
  const started = await coordinating({ verify: false, storage });
  const { kit, threadId, coordinatorId } = started;
  askedOnNoIssue(storage, coordinatorId, QUESTION, ["main", "release/2"], 1_000);
  kit.thread(threadId).status = "idle";
  return {
    ...started,
    storage,
    /** Every doorbell that reached the Coordinator, in order. */
    doorbells: () => kit.doorbellsDelivered(threadId),
  };
}

test("crew_ask_user returns at once, and the question waits on its issue and on the board under Needs you with its options and the one recommended", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);
  kit.thread(threadId).status = "idle";
  const answer = textOf(await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], recommended: "release/2", issue: "WEB-1" }, threadId));
  assert.equal(answer, "Asked the user d1 in WEB-1's feed; WEB-1 waits under Needs you on their board until they answer. Carry on with other work, or end your turn: their answer wakes you, and crew_catch_up returns it.");

  const board = await boardOf(kit, coordinatorId);
  assert.deepEqual(
    board.decisions.map(({ id, issueId, question, options, recommended, outcome }) => ({ id, issueId, question, options, recommended, given: outcome })),
    [{ id: d1, issueId: "WEB-1", question: QUESTION, options: [{ label: "main", details: null }, { label: "release/2", details: null }], recommended: "release/2", given: null }],
  );
  assert.deepEqual(boardGroups(board.decisions, board.issues, { showEmpty: false }).map(({ lane, rows }) => [lane, rows.map((row) => row.kind)]), [["needs-you", ["issue"]]], "the issue it flags, and no row of its own");
  assert.deepEqual(board.issues.map(({ id, needsYou }) => [id, needsYou]), [["WEB-1", QUESTION]], "the question is the issue's Needs you line");
  assert.ok(kit.invalidated().includes(boardTag(coordinatorId)), "the board reads it again");
  assert.deepEqual(await kit.rpc.needsYou({ keys: [coordinatorId] }), { [coordinatorId]: 1 });
  const work = (await kit.rpc.openIssues({ keys: [coordinatorId] }))[coordinatorId];
  assert.deepEqual([work?.needsYou.map(({ id, reason }) => [id, reason]), work?.decisions], [[["WEB-1", QUESTION]], []], "another plugin reads the question as the issue's reason, not as a decision apart");
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /### Needs you \(1\)\n- WEB-1 "[^"]+" \([^)]+\): Not planned; needs you: Target main or release\/2\?$/m, "catch-up's board says it too");
  assert.deepEqual(kit.doorbellsDelivered(threadId), [], "asking wakes nobody");
  assert.match(textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId)), /- \S+: asked the user \(d1\): Target main or release\/2\? The recommended option was "release\/2"\. Not answered yet\.$/m);
});

test("crew_ask_user refuses a recommended option that is not one of its options, naming them, and asks nothing", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);

  const unlisted = await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], recommended: "release/3", issue: "WEB-1" }, threadId);
  assert.ok(isRefusal(unlisted));
  assert.equal(textOf(unlisted), 'crew_ask_user is refused: recommended "release/3" is not one of the options, "main", "release/2". Give one of them as written, or leave recommended out.');
  const optionless = await kit.call("crew_ask_user", { question: QUESTION, recommended: "main", issue: "WEB-1" }, threadId);
  assert.ok(isRefusal(optionless));
  assert.equal(textOf(optionless), 'crew_ask_user is refused: recommended "main" names no option, and the question offers none. Give options, or leave recommended out.');
  assert.deepEqual(kit.store.decisions(coordinatorId), []);

  assert.match(textOf(await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], recommended: "main", issue: "WEB-1" }, threadId)), /^Asked the user d1/, "following the refusal's way forward asks it");
});

/** A question's context and an option's details as a manager writes them: Markdown with a table, a list and a diagram. */
const CONTEXT = "The release branch freezes Friday.\n\n```mermaid\nflowchart LR\n  fix --> release/2 --> customers\n```";
const DETAILS = "Ships Friday with the fix.\n\n| Branch | Ships |\n| --- | --- |\n| release/2 | Friday |\n\n- main waits a week";

test("crew_ask_user takes options as labels or with their details, and a context; answered, issue_read and the next agent's brief carry the context and the chosen option's details, and catch-up its label alone", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  await kit.call("issue_create", ISSUE, threadId);

  const asked = await kit.call("crew_ask_user", { question: QUESTION, context: CONTEXT, options: [{ label: "release/2", details: DETAILS }, { label: "main" }, "hold"], recommended: "release/2", issue: "WEB-1" }, threadId);
  assert.match(textOf(asked), /^Asked the user d1/);
  assert.deepEqual(kit.store.decisions(coordinatorId).map(({ context, options }) => ({ context, options })), [
    { context: CONTEXT, options: [{ label: "release/2", details: DETAILS }, { label: "main", details: null }, { label: "hold", details: null }] },
  ], "a label alone, as a string or an object, has no details");
  const open = textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId));
  assert.ok(open.includes(`: Target main or release/2? The recommended option was "release/2". Not answered yet.\n  \n  The context given with the question:\n  \n  The release branch freezes Friday.\n  \n  \`\`\`mermaid\n`), open);
  assert.doesNotMatch(open, /Ships Friday/, "no option's details before one is chosen");

  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "release/2" });
  await settled();
  const read = textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId));
  assert.ok(read.includes(`They answered at `), read);
  assert.ok(read.includes(`\n  \n  The details of the option they chose, "release/2":\n  \n  Ships Friday with the fix.\n  \n  | Branch | Ships |\n  | --- | --- |\n  | release/2 | Friday |\n  \n  - main waits a week`), read);
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(caughtUp, /You offered: "release\/2", "main", "hold"\. They chose "release\/2"\./);
  assert.doesNotMatch(caughtUp, /Ships Friday|freezes Friday/, "catch-up gives the answer's label alone, never the manager's own details or context");

  const prompt = kit.thread(threadIn(textOf(await kit.call("agent_start", { issue: "WEB-1" }, threadId)))).spawnedWith.prompt ?? assert.fail("spawned without a prompt");
  const decisions = prompt.split("\n\n## ").find((part) => part.startsWith("Decisions on WEB-1")) ?? assert.fail("no Decisions heading");
  assert.ok(decisions.includes("The context given with the question:\n  \n  The release branch freezes Friday.") && decisions.includes(`The details of the option they chose, "release/2":\n  \n  Ships Friday with the fix.`), decisions);
});

test("crew_ask_user refuses details, context or a diagram past its limit, naming the limit, and asks nothing; a ```mermaid line inside another code block is no diagram, and one in a quote is", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);
  const ask = (input: object) => kit.call("crew_ask_user", { question: QUESTION, issue: "WEB-1", ...input }, threadId);
  const diagram = (lines: number) => `\`\`\`mermaid\nflowchart LR\n${"  a --> b\n".repeat(lines)}\`\`\``;
  const quotedPair = `${diagram(1)}\n\n${diagram(1)}`.replace(/^/gm, "> ");

  await assert.rejects(ask({ options: [{ label: "main", details: "x".repeat(3_001) }] }), /The limit for an option's details is 3,000 characters, not counting an image's link; this is 3,001/);
  await assert.rejects(ask({ options: ["a", "b", "c"].map((label) => ({ label, details: "x".repeat(2_800) })) }), /The limit for all options' details together is 8,000 characters, not counting an image's link; these are 8,400/);
  await assert.rejects(ask({ options: [{ label: "main", details: `Two views.\n\n${diagram(1)}\n\n${diagram(1)}` }] }), /The limit is one ```mermaid diagram in an option's details; this has 2/);
  await assert.rejects(ask({ options: [{ label: "main", details: quotedPair }] }), /The limit is one ```mermaid diagram in an option's details; this has 2/, "two diagrams in a quote are two diagrams");
  await assert.rejects(ask({ options: [{ label: "main", details: diagram(160) }] }), /The limit for a ```mermaid diagram in an option's details is 1,500 characters; this one has 1,6\d\d/);
  const refused = async (input: object) => {
    const result = await ask(input);
    assert.ok(isRefusal(result));
    return textOf(result);
  };
  assert.equal(await refused({ context: "x".repeat(4_001) }), "crew_ask_user is refused and nothing was asked: The limit for a question's context is 4,000 characters, not counting an image's link; this is 4,001.");
  assert.match(await refused({ context: `${diagram(1)}\n${diagram(1)}` }), /The limit is one ```mermaid diagram in a question's context; this has 2/);
  assert.match(await refused({ context: quotedPair }), /The limit is one ```mermaid diagram in a question's context; this has 2/);
  assert.deepEqual(kit.store.decisions(coordinatorId), []);

  const quoted = `How to write one:\n\n~~~markdown\n${diagram(1)}\n~~~\n\n${diagram(1)}`;
  const atLimits = ["a", "b"].map((label) => ({ label, details: "x".repeat(3_000) }));
  assert.match(textOf(await ask({ context: quoted, options: [...atLimits, { label: "c", details: "x".repeat(2_000) }] })), /^Asked the user d1/, "each limit reached, and a diagram quoted in another block, is taken");
  assert.match(textOf(await ask({ context: diagram(300) })), /^Asked the user d2/, "a context's one diagram has no limit of its own but the context's (d139)");
});

test("the board's contract holds an option to its rules: a label on one line of up to 80 characters, details of up to 3,000", () => {
  const board = (option: object) => coordinatorContract.board.output.shape.decisions.safeParse([{ id: d1, issueId: null, question: QUESTION, context: null, details: null, options: [option], recommended: null, askedAt: 1_000, outcome: null, cap: null }]).success;
  assert.equal(board({ label: "main", details: "Ships Friday." }), true);
  assert.equal(board({ label: "main", details: null }), true);
  assert.equal(board({ label: "main\nrelease/2", details: null }), false);
  assert.equal(board({ label: "x".repeat(81), details: null }), false);
  assert.equal(board({ label: "main", details: "x".repeat(3_001) }), false);
});

test("crew_ask_user from a manager with no chat refuses a question that names no issue and asks nothing; the way forward it names, an issue filed for it, asks", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });

  const refused = await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"] }, threadId);
  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), /you have no chat, so every question goes into the feed of the issue it is about\. Name that issue in issue, or file one for it with issue_create first and name it\./);
  assert.deepEqual(kit.store.decisions(coordinatorId), []);

  const filed = await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);
  const issue = /\[([A-Z]+-\d+)\]/.exec(textOf(filed))?.[1] ?? assert.fail("no issue id");
  assert.match(textOf(await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], issue }, threadId)), /^Asked the user d1 in [A-Z]+-1's feed/);
});

test("while a decision waits for the user, an agent's handoff still wakes the regional manager", async () => {
  const { kit, threadId, doorbells } = await asked();
  kit.thread(threadId).status = "active";
  const agentThreadId = (await startedAgent(kit, threadId, { title: "Add retries", brief: "Do it." })).agentThreadId;
  kit.thread(threadId).status = "idle";

  await kit.call("agent_handoff", { status: "blocked", summary: "Needs a staging key", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] }, agentThreadId);
  await settled();

  assert.deepEqual(doorbells(), [doorbellOf(`WEB-1 "Add retries" (a1) handed off: blocked`)]);
});

test("an answer wakes the Coordinator with its own question, and crew_catch_up returns the question and the answer", async () => {
  const { kit, threadId, coordinatorId, doorbells } = await asked();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "release/2" });
  await settled();

  assert.deepEqual(doorbells(), [doorbellOf(`The user answered your question d1: ${QUESTION}`)]);
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(caughtUp, /### The user answered your question d1\n\nAt \S+ You asked: Target main or release\/2\? You offered: "main", "release\/2"\. They chose "release\/2"\./);
  assert.match(caughtUp, /## Decisions\n\nNone waiting for the user\./);

  const board = await boardOf(kit, coordinatorId);
  assert.deepEqual(boardGroups(board.decisions, board.issues, { showEmpty: false }), [], "answered, it is on no lane");
  assert.equal(answerOf(board.decisions[0] ?? assert.fail("no decision"))?.text, "release/2");
  assert.deepEqual(await kit.rpc.needsYou({ keys: [coordinatorId] }), { [coordinatorId]: 0 }, "the badge counts no issue for it");
});

test("the badge counts the issues each board shows under Needs you, blocked, waiting in their thread or failed; a question on no issue sits there first until answered", async () => {
  const { kit, threadId, coordinatorId, storage } = await asked();
  askedOnNoIssue(storage, coordinatorId, "Ship on Friday?", [], 1_100);
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decisionIdSchema.parse("d2"), answer: "No" });
  const agents = [];
  for (const title of ["Blocked", "Asking", "Failing", "Running", "Stopped"]) agents.push((await startedAgent(kit, threadId, { title, brief: "Do it." })).agentThreadId);
  const [blocked = "", asking = "", failing = ""] = agents;
  await kit.call("agent_handoff", { status: "blocked", summary: "Needs a staging key", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] }, blocked);
  kit.thread(blocked).status = "idle";
  kit.thread(asking).hasPendingInteraction = true;
  kit.thread(failing).status = "error";
  await kit.call("agent_stop", { agent: "a5" }, threadId);
  const { threadId: otherThread } = await kit.startManager("Ship the billing export", { verify: false });
  const other = kit.store.roleOfThread(otherThread);
  assert.equal(other?.kind, "coordinator");

  /** The ids under Needs you, as the board draws its lanes. */
  const drawn = async (id: CoordinatorId) => {
    const board = await boardOf(kit, id);
    const lane = boardGroups(board.decisions, board.issues, { showEmpty: false }).find(({ lane }) => lane === "needs-you")?.rows ?? [];
    return lane.map((item) => (item.kind === "unfiled-question" ? item.decision.id : item.issue.id));
  };
  assert.deepEqual(await drawn(coordinatorId), ["d1", "WEB-1", "WEB-2", "WEB-3"]);
  assert.deepEqual(await drawn(other.coordinatorId), []);

  const counts = await kit.rpc.needsYou({ keys: [coordinatorId, other.coordinatorId] });
  assert.deepEqual(counts, { [coordinatorId]: 3, [other.coordinatorId]: 0 });
  assert.deepEqual(needsYouBadge(Object.values(counts)), { count: 3, tone: "critical", label: "3 issues need you" });

  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "main" });
  assert.deepEqual(await drawn(coordinatorId), ["WEB-1", "WEB-2", "WEB-3"]);
  assert.deepEqual(needsYouBadge(Object.values(await kit.rpc.needsYou({ keys: [coordinatorId, other.coordinatorId] }))), { count: 3, tone: "critical", label: "3 issues need you" });
});

test("a question about an issue flags it Needs you until the user answers, its line the question, and the badge counts it once: 1 for one question on one issue, not 2", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);
  assert.match(textOf(await kit.call("crew_ask_user", { question: "Start WEB-1 now?", options: ["Yes", "Not yet"], issue: "WEB-1" }, threadId)), /^Asked the user d1/);

  const board = await boardOf(kit, coordinatorId);
  assert.deepEqual(board.issues.map((issue) => [issue.id, laneOf(issue), issue.headline, issue.needsYou]), [["WEB-1", "needs-you", "Not planned", "Start WEB-1 now?"]]);
  assert.deepEqual(board.decisions.map(({ id, issueId }) => [id, issueId]), [["d1", "WEB-1"]]);
  assert.deepEqual(needsYouBadge(Object.values(await kit.rpc.needsYou({ keys: [coordinatorId] }))), { count: 1, tone: "critical", label: "1 issue needs you" });

  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "Yes" });
  assert.deepEqual((await boardOf(kit, coordinatorId)).issues.map(laneOf), ["backlog"]);
  assert.equal(needsYouBadge(Object.values(await kit.rpc.needsYou({ keys: [coordinatorId] }))), null);

  const read = textOf(await kit.call("issue_read", { id: "WEB-1" }, threadId));
  assert.match(read, /### Decisions\n\n[^#]*- \S+: asked the user \(d1\): Start WEB-1 now\? They answered at \S+: Yes$/m, "answered, it stays among the issue's decisions");
  const feed = await kit.rpc.issueFeed({ coordinatorId, issueId: issueIdSchema.parse("WEB-1") });
  const asked = feed.entries.flatMap((entry) => (entry.kind === "decision" && entry.decision.kind === "asked" ? [entry.decision] : []));
  assert.deepEqual(asked.map(({ id, question, outcome }) => [id, question, outcome]), [["d1", "Start WEB-1 now?", { kind: "answered", text: "Yes", source: { kind: "feed" }, at: asked[0]?.outcome?.at }]], "and in its feed");

  const unknown = await kit.call("crew_ask_user", { question: "Start WEB-9?", issue: "WEB-9" }, threadId);
  assert.ok(isRefusal(unknown));
  assert.equal(textOf(unknown), "You have no issue WEB-9. crew_catch_up lists your open issues, and issue_search finds any, open or closed.");
});

test("the badge names one waiting issue in the singular, and shows nothing when nothing waits", () => {
  assert.deepEqual(needsYouBadge([1]), { count: 1, tone: "critical", label: "1 issue needs you" });
  assert.equal(needsYouBadge([0]), null);
  assert.equal(needsYouBadge([]), null);
});

test("an answer in the user's own words reaches crew_catch_up whole, and never the doorbell", async () => {
  const { kit, threadId, coordinatorId, doorbells } = await asked();
  const theirs = "Neither yet.\nAsk me again after the freeze.";
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: theirs });
  await settled();

  assert.ok(doorbells().every((text) => !text.includes("freeze")));
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /You offered: "main", "release\/2"\. Their answer, in their own words:\n\nNeither yet\.\nAsk me again after the freeze\./);
});

test("a decision is answered once: a second answer is refused, and the first stands and wakes once", async () => {
  const { kit, coordinatorId, doorbells } = await asked();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "main" });
  await assert.rejects(async () => kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "release/2" }), { code: "conflict", message: "d1 was already answered or withdrawn; an answer can't be changed." });
  await settled();

  const outcome = (await kit.rpc.board({ coordinatorId })).decisions[0]?.outcome;
  assert.equal(outcome?.kind === "answered" && outcome.text, "main");
  assert.equal(doorbells().length, 1);
});

test("only the Coordinator that asked can be answered: another's decision is refused as unknown", async () => {
  const { kit, coordinatorId } = await asked();
  const { threadId: theirs } = await kit.startManager("Ship the billing export", { verify: false });
  const role = kit.store.roleOfThread(theirs);
  assert.equal(role?.kind, "coordinator");
  const other = role.coordinatorId;

  await assert.rejects(async () => kit.rpc.answerDecision({ coordinatorId: other, decisionId: d1, answer: "main" }), { code: "not_found" });
  assert.equal((await kit.rpc.board({ coordinatorId })).decisions[0]?.outcome, null);
});

test("crew_ask_user refuses more than five options, two alike or a question on two lines, and asks nothing", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);
  for (const input of [
    { question: QUESTION, options: ["a", "b", "c", "d", "e", "f"], issue: "WEB-1" },
    { question: QUESTION, options: ["main", "main"], issue: "WEB-1" },
    { question: "Target main\nor release/2?", options: [], issue: "WEB-1" },
  ]) {
    await assert.rejects(kit.call("crew_ask_user", input, threadId));
  }
  assert.deepEqual(kit.store.decisions(coordinatorId), []);
});

test("a question about an issue reads that issue's open tab again at once, and no other issue's", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, threadId);
  await kit.call("issue_create", { ...ISSUE, title: "Dead letters", status: "backlog" }, threadId);
  const before = kit.invalidated().length;
  await kit.call("crew_ask_user", { question: "Start WEB-1 now?", options: ["Yes", "Not yet"], issue: "WEB-1" }, threadId);
  const tags = kit.invalidated().slice(before).filter((tag) => tag.startsWith("issue:"));
  assert.deepEqual(tags, [issueTag(coordinatorId, issueIdSchema.parse("WEB-1"))]);
});

test("a cap question whose issue's pull request merged leaves Needs you, on the board and in the needsYou count, while one on an open issue stays; the board sends each question's cap", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  for (const title of ["Add retries", "Dead letters"]) {
    const { issue, agentThreadId } = await startedAgent(kit, threadId, { title });
    await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
  }
  const needsYouLane = async () => {
    const board = await boardOf(kit, coordinatorId);
    const lane = boardGroups(board.decisions, board.issues, { showEmpty: false }).find(({ lane: name }) => name === "needs-you")?.rows ?? [];
    return lane.map((row) => (row.kind === "unfiled-question" ? row.decision.id : row.issue.id));
  };
  const counted = async () => (await kit.rpc.needsYou({ keys: [coordinatorId] }))[coordinatorId];
  assert.deepEqual(await needsYouLane(), ["WEB-1", "WEB-2"]);
  assert.deepEqual(await counted(), 2);
  // why the RPC's own answer, unparsed: a parse would drop a key the payload must not carry.
  const raw = await kit.rpc.board({ coordinatorId });
  assert.deepStrictEqual(raw.decisions.map((decision) => Object.keys(decision).sort()), [0, 1].map(() => ["askedAt", "cap", "context", "details", "id", "issueId", "options", "outcome", "question", "recommended"]));
  assert.deepStrictEqual(raw.decisions.map(({ cap, recommended }) => [cap, recommended]), [[3, null], [3, null]], "the plugin's own question recommends no option");

  const web1 = kit.store.agents(coordinatorId).find(({ issueId, ended }) => issueId === "WEB-1" && ended === null) ?? assert.fail("no holder");
  const branch = kit.thread(web1.threadId ?? assert.fail("no thread")).environmentBranchName ?? assert.fail("no branch");
  kit.github.prs.set(branch, { number: 41, state: "MERGED", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
  kit.clock.now += 60_000;
  await kit.tick();
  await settled();

  assert.equal((await boardOf(kit, coordinatorId)).issues.find(({ id }) => id === "WEB-1")?.status, "done");
  assert.deepEqual(await needsYouLane(), ["WEB-2"], "WEB-1's question no longer flags it; WEB-2's does");
  assert.deepEqual(await counted(), 1);
  assert.equal(kit.store.decision(d1)?.outcome, null, "nothing was written: the question is still unanswered");
});

test("a cap question asked while the board's host read is held arrives with its issue's reason: the badge counts the issue from the read that placed it, as the board shows it", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  const fresh = threadIn(textOf(await kit.call("agent_start", { issue }, threadId)));
  await kit.call("agent_handoff", { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD }, fresh);
  await kit.idle(fresh, "Handed off.");
  await settled();
  const a2 = kit.store.agents(coordinatorId).find(({ threadId: agentThread }) => agentThread === fresh) ?? assert.fail("no a2");
  const third = kit.store.latestHandoff(coordinatorId, a2.id)?.check ?? assert.fail("no check");
  const running = third.verdict.state === "running" ? third.verdict : assert.fail(`the verdict is ${third.verdict.state}`);
  const checkout = running.checkout ?? assert.fail("no checkout");

  kit.threadLists.holding = true;
  const badge = kit.rpc.needsYou({ keys: [coordinatorId] });
  await settled();
  // The third verdict returns and settles while the badge's host read is held, asking the user.
  kit.store.receiveVerdict(third.id, { state: "returned", attachments: [], verifierThreadId: running.verifierThreadId, headSha: HEAD, checkout, criteria: [{ criterion: "npm test passes", result: "fail", shows: "Ran it.", evidence: "# fail 1" }], blocking: [], findings: [], triage: [], model: { providerId: "codex", model: "gpt-default" }, sameModel: false }, Date.now());
  kit.store.settleReturned(third.id, { kind: "checked", refused: null, ci: { kind: "none" } }, Date.now(), null);
  kit.threadLists.holding = false;
  for (const release of kit.threadLists.held.splice(0)) release();

  assert.deepStrictEqual((await badge)[coordinatorId], 1, "the issue the question flags, once");
  const board = await kit.rpc.board({ coordinatorId });
  assert.deepStrictEqual([board.decisions.length, board.issues.map(({ needsYou }) => needsYou)], [1, ["At its cap of 3 failed verifications: ✗ Failed verification: Retries land with backoff"]]);
});

test("a failure that asks at the cap while crew_catch_up's host read is held is told by the next catch-up, with its question and the lock", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  const fresh = threadIn(textOf(await kit.call("agent_start", { issue }, threadId)));
  await kit.call("agent_handoff", { status: "done", summary: "Retries land with backoff", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD }, fresh);
  await kit.idle(fresh, "Handed off.");
  await settled();
  const a2 = kit.store.agents(coordinatorId).find(({ threadId: agentThread }) => agentThread === fresh) ?? assert.fail("no a2");
  const third = kit.store.latestHandoff(coordinatorId, a2.id)?.check ?? assert.fail("no check");
  const running = third.verdict.state === "running" ? third.verdict : assert.fail(`the verdict is ${third.verdict.state}`);
  const checkout = running.checkout ?? assert.fail("no checkout");

  kit.threadLists.holding = true;
  const caughtUp = kit.call("crew_catch_up", {}, threadId);
  while (kit.threadLists.held.length === 0) await new Promise((resolve) => setImmediate(resolve));
  // The third verdict returns and settles while catch-up reads a2's thread, asking the user.
  kit.store.receiveVerdict(third.id, { state: "returned", attachments: [], verifierThreadId: running.verifierThreadId, headSha: HEAD, checkout, criteria: [{ criterion: "npm test passes", result: "fail", shows: "Ran it.", evidence: "# fail 1" }], blocking: [], findings: [], triage: [], model: { providerId: "codex", model: "gpt-default" }, sameModel: false }, Date.now());
  kit.store.settleReturned(third.id, { kind: "checked", refused: null, ci: { kind: "none" } }, Date.now(), null);
  kit.threadLists.holding = false;
  for (const release of kit.threadLists.held.splice(0)) release();

  const first = textOf(await caughtUp);
  // why the failure's own update only: the board and the lookups the updates are worded with are read after bb's thread list, so they may already name the question.
  assert.doesNotMatch(first, /This was WEB-1's 3rd failed verification/, "the failure that asked is newer than this catch-up's read of its updates");
  const next = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(next, /This was WEB-1's 3rd failed verification, its cap: nothing went back to an agent, and the plugin asked the user \(d1\)\. Until the user answers d1, agent_start, agent_message and an accept of WEB-1 are refused\./);
  assert.match(/## Decisions\n\n[^#]*/.exec(next)?.[0] ?? assert.fail("no decisions section"), /- d1 on WEB-1, asked /);
});

test("a catch-up whose call is aborted while it reads bb leaves its updates unread: the next catch-up returns them", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  await startedAgent(kit, threadId);
  textOf(await kit.call("crew_catch_up", {}, threadId));
  await kit.rpc.commentIssue({ coordinatorId, issueId: issueIdSchema.parse("WEB-1"), text: "Use the staging key.", replyTo: null, submission: newSubmission() });

  const aborted = new AbortController();
  kit.threadLists.holding = true;
  const caughtUp = kit.call("crew_catch_up", {}, threadId, aborted.signal);
  while (kit.threadLists.held.length === 0) await new Promise((resolve) => setImmediate(resolve));
  aborted.abort();
  kit.threadLists.holding = false;
  for (const release of kit.threadLists.held.splice(0)) release();
  assert.match(textOf(await caughtUp), /Use the staging key\./, "the answer nobody receives still holds it");

  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /### The user commented on WEB-1[^\n]*\n\n[^\n]*In their own words:\n\nUse the staging key\./);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /Nothing new since your last catch-up/, "an answered catch-up marks it read");
});

/** A regional manager with an agent on WEB-1 that asked QUESTION, caught up, its thread busy so a doorbell waits in bb's queue. */
async function askedWhileBusy() {
  const started = await coordinating({ verify: false });
  const { kit, threadId } = started;
  await startedAgent(kit, threadId);
  await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], issue: "WEB-1" }, threadId);
  await kit.call("crew_catch_up", {}, threadId);
  await settled();
  kit.thread(threadId).status = "active";
  return started;
}

const ANSWERED = /The user answered your question d1/;

test("an answer that lands while crew_catch_up reads bb keeps its queued doorbell, which wakes the manager to the next catch-up that returns it", async () => {
  const { kit, threadId, coordinatorId } = await askedWhileBusy();
  const { started: caughtUp, release } = await holdingThreadLists(kit, 1, () => kit.call("crew_catch_up", {}, threadId));
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "release/2" });
  await settled();
  assert.equal(kit.queued(threadId).length, 1, "the answer's doorbell waits behind the catch-up's turn");
  release();

  assert.doesNotMatch(textOf(await caughtUp), ANSWERED, "newer than the catch-up's read");
  await settled();
  const [doorbell = assert.fail("the doorbell was taken back")] = kit.queued(threadId);
  await kit.dispatch(doorbell);
  assert.match(kit.doorbellsDelivered(threadId).at(-1) ?? "", /The user answered your question d1/);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), ANSWERED);
});

test("a catch-up called while another reads bb returns an answer once between them", async () => {
  const { kit, threadId, coordinatorId } = await askedWhileBusy();
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "release/2" });
  const { started: first, release } = await holdingThreadLists(kit, 1, () => kit.call("crew_catch_up", {}, threadId));
  const second = kit.call("crew_catch_up", {}, threadId);
  // why not required to read bb too: a catch-up that waits for the first to end reads it only after the release.
  await turnsUntil(() => kit.threadLists.held.length === 2);
  release();

  const texts = (await Promise.all([first, second])).map(textOf);
  assert.equal(texts.filter((text) => ANSWERED.test(text)).length, 1);
});

test("an answer to the plugin's question at the cap, sent as its issue is canceled while bb is read, is refused and stores nothing", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  const holderThread = await toCap(kit, threadId, coordinatorId, issue, agentThreadId);
  const holder = kit.store.agents(coordinatorId).find(({ threadId: agentThread }) => agentThread === holderThread) ?? assert.fail("no holder");
  await kit.call("agent_stop", { agent: holder.id }, threadId);
  await settled();
  const before = kit.store.unread(coordinatorId).length;

  const { started: answered, release } = await holdingThreadLists(kit, 1, async () => kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "One more round" }));
  // The manager cancels WEB-1, as issue_update writes it, while the answer's host read is held.
  const canceled = kit.store.updateIssue(coordinatorId, issueIdSchema.parse(issue), { closed: { as: "canceled", at: Date.now() } }, { requireUnheld: true, closes: new Map(), at: Date.now() });
  assert.ok("issue" in canceled, "the cancel was written");
  release();

  await assert.rejects(answered, { code: "conflict", message: "d1 no longer takes an answer: WEB-1 is Canceled, so no round is left for it to allow." });
  assert.equal(kit.store.decision(d1)?.outcome, null);
  assert.ok(!kit.store.unread(coordinatorId).slice(before).some(({ event }) => event.kind === "decision-answered"), "nobody is told of an answer");
});

test("a question on an issue whose pull request merges before the user answers keeps it under Needs you, on the board, the badge and openIssues, until they answer", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const { agentThreadId } = await startedAgent(kit, threadId, { title: "Add retries" });
  assert.match(textOf(await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], issue: "WEB-1" }, threadId)), /^Asked the user d1/);
  const branch = kit.thread(agentThreadId).environmentBranchName ?? assert.fail("no branch");
  kit.github.prs.set(branch, { number: 41, state: "MERGED", isDraft: false, reviewDecision: null, head: HEAD, rollup: "SUCCESS", failed: [] });
  kit.clock.now += 60_000;
  await kit.tick();
  await settled();

  const board = await boardOf(kit, coordinatorId);
  assert.deepEqual(board.issues.map(({ id, status, needsYou }) => [id, status, needsYou]), [["WEB-1", "done", QUESTION]]);
  assert.deepEqual(boardGroups(board.decisions, board.issues, { showEmpty: false }).map(({ lane, rows }) => [lane, rows.length]), [["needs-you", 1]], "Done, and still under Needs you");
  assert.deepEqual(await kit.rpc.needsYou({ keys: [coordinatorId] }), { [coordinatorId]: 1 });
  assert.deepEqual((await kit.rpc.openIssues({ keys: [coordinatorId] }))[coordinatorId]?.needsYou.map(({ id, reason }) => [id, reason]), [["WEB-1", QUESTION]]);

  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "main" });
  assert.deepEqual(boardGroups((await boardOf(kit, coordinatorId)).decisions, (await boardOf(kit, coordinatorId)).issues, { showEmpty: false }).map(({ lane }) => lane), ["done"], "answered, it rests in Done");
  assert.deepEqual(await kit.rpc.needsYou({ keys: [coordinatorId] }), { [coordinatorId]: 0 });
});

test("an issue whose agent is blocked and that a question waits on gives the question as its Needs you line and published reason, the block as its headline", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const { agentThreadId } = await startedAgent(kit, threadId, { title: "Add retries" });
  await kit.call("agent_handoff", { status: "blocked", summary: "Needs a staging key", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] }, agentThreadId);
  kit.thread(agentThreadId).status = "idle";
  await settled();
  assert.match(textOf(await kit.call("crew_ask_user", { question: QUESTION, options: ["main", "release/2"], issue: "WEB-1" }, threadId)), /^Asked the user d1/);

  const board = await boardOf(kit, coordinatorId);
  assert.deepEqual(board.issues.map(({ needsYou, headline }) => [needsYou, headline]), [[QUESTION, "Blocked: Needs a staging key"]]);
  assert.deepEqual((await kit.rpc.openIssues({ keys: [coordinatorId] }))[coordinatorId]?.needsYou.map(({ reason }) => reason), [QUESTION]);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /- WEB-1 "Add retries" \([^)]+\): Blocked: Needs a staging key; needs you: Target main or release\/2\?$/m);
});

test("a question on no issue is answered in the manager's thread: catch-up says so, crew_record_answer records the user's words, and it leaves Needs you", async () => {
  const { kit, threadId, coordinatorId } = await asked();
  const decisions = /## Decisions\n\n[^#]*/.exec(textOf(await kit.call("crew_catch_up", {}, threadId)))?.[0] ?? assert.fail("no decisions section");
  assert.match(decisions, /- d1 on no issue, asked \S+: Target main or release\/2\? Options: "main", "release\/2"\. It names no issue, so the user answers it in your thread, where its row under Needs you takes them: record their answer with crew_record_answer\./);

  assert.equal(
    textOf(await kit.call("crew_record_answer", { decision: "d1", answer: "release/2, and tag it", source: "chat" }, threadId)),
    "Recorded the user's answer to d1, given in chat; it has left Needs you on their board. Act on it now: recording it doesn't wake you.",
  );
  const board = await boardOf(kit, coordinatorId);
  assert.deepEqual(boardGroups(board.decisions, board.issues, { showEmpty: false }), [], "the row is gone");
  assert.deepEqual(kit.store.decision(d1)?.outcome, { kind: "answered", text: "release/2, and tag it", source: { kind: "chat" }, at: kit.store.decision(d1)?.outcome?.at });
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.doesNotMatch(caughtUp, /The user answered/, "the manager recorded it, so no update tells it again");
  assert.match(caughtUp, /## Decisions\n\nNone waiting for the user\./);

  const again = await kit.call("crew_record_answer", { decision: "d1", answer: "main", source: "chat" }, threadId);
  assert.ok(isRefusal(again));
  assert.equal(textOf(again), "crew_record_answer is refused: d1 was already answered in chat, and that can't be changed.");
  assert.equal(answerOf(kit.store.decision(d1) ?? assert.fail("no decision"))?.text, "release/2, and tag it", "the first answer stands");
});
