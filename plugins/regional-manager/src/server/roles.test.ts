import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { agentIdSchema } from "../model/agent/agent.ts";
import { issueIdSchema } from "../model/issue/issue.ts";
import { DISPLAY_NAME } from "../name.ts";
import { SEEDS } from "./memory/memory-files.ts";
import { HEAD } from "./testing/fake-bb/environments.ts";
import { coordinating, startedAgent } from "./testing/flows.ts";
import { harness } from "./testing/harness.ts";
import { isRefusal, textOf } from "./testing/helpers.ts";
import { finalCheckBrief } from "./verify/verifier-brief.ts";

const COORDINATOR_TOOLS = ["crew_catch_up", "crew_memory_read", "crew_memory_write", "crew_remind", "crew_ask_user", "crew_record_answer", "crew_withdraw_question", "crew_end_turn", "crew_reply", "issue_create", "issue_update", "issue_read", "issue_search", "agent_start", "agent_message", "agent_stop", "issue_comment"];

test("a regional manager is offered its tools, its skill and rules naming the product", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");

  const configuration = kit.configurationFor(threadId, {});
  assert.deepEqual(configuration.tools, COORDINATOR_TOOLS);
  assert.ok(configuration.skills.includes("regional-manager"));
  assert.ok(configuration.instructions?.startsWith("You are a regional manager:"));
  assert.ok(configuration.instructions?.includes(`starting "[${DISPLAY_NAME}]"`), "its wake messages are headed with the product's name");
});

const WRITING_HEADING = "## How you write to the user";
const INSTRUCTIONS_CAP = 32_768;

test("only a regional manager's rules say how it writes to the user, every direction of it, within bb's instructions cap", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  await kit.call("agent_handoff", { status: "done", summary: "Did it", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  const verdict = kit.store.latestHandoff(coordinatorId, agentIdSchema.parse("a1"))?.check?.verdict;
  const verifierThreadId = verdict?.state === "running" ? verdict.verifierThreadId : assert.fail("no verifier running");

  const rules = kit.configurationFor(threadId, {}).instructions ?? "";
  const section = rules.slice(rules.indexOf(WRITING_HEADING));
  assert.ok(rules.includes(WRITING_HEADING));
  for (const direction of [
    /Lead with the answer: the verdict and its main caveat first/,
    /length in proportion to the question\. A yes\/no question gets a few sentences/,
    /Pick the format that fits the content.*Never chop connected reasoning into bullets/,
  ]) assert.match(section, direction);
  for (const direction of [
    /Write like a senior engineer in chat: plain words and contractions, with no greetings, emojis, filler phrases or hype/,
    /Make it short by cutting content, not grammar: drop low-value material rather than writing clipped, telegraphic sentences/,
    /Stay quiet when nothing changed for the user\. A wake for something you expected, something the user did themselves .*, or something that only confirms work already under way gets your bookkeeping .* and no reply\. End such a turn by calling crew_end_turn with a one-line reason, and write nothing/,
    /so is an agent's progress, a failed check whose findings went back to its agent, and a verified handoff its agent still ships\./,
  ]) assert.match(rules, direction);
  assert.doesNotMatch(rules, /summary for the user at the end of a turn/, "no rule asks for a summary every turn");
  assert.ok(rules.length < INSTRUCTIONS_CAP, `${rules.length} characters`);

  for (const thread of [agentThreadId, verifierThreadId]) assert.ok(!kit.configurationFor(thread, {}).instructions?.includes(WRITING_HEADING), thread);
});

test("a regional manager's rules send it to issue_search for earlier work, within bb's instructions cap", async () => {
  const { kit, threadId } = await coordinating();
  const rules = kit.configurationFor(threadId, {}).instructions ?? assert.fail("a manager with no rules");
  assert.match(rules, /Before you plan new work, brief an agent on work like earlier work, or tell the user what was done before, find it with issue_search \(words or an id\), read what matters with issue_read, read any report it names with crew_memory_read, and read NOTES\.md unless this conversation holds its latest text\./);
  assert.ok(rules.length < INSTRUCTIONS_CAP, `${rules.length} characters`);
});

test("a regional manager's rules say its catch-up gives open work, the goal and the rules, and send it to issue_search for closed issues, within bb's instructions cap", async () => {
  const { kit, threadId } = await coordinating();
  const rules = kit.configurationFor(threadId, {}).instructions ?? assert.fail("a manager with no rules");
  assert.match(rules, /- Call crew_catch_up first, at the start of every turn\. It gives each update once, in full, then your open work, your goal and the user's rules, and any file the user edited; it counts your closed issues, which issue_search finds, and names NOTES\.md, CREW\.md and your other files without their text\./);
  assert.match(rules, /issue_search for earlier or closed work, crew_memory_read for a file this conversation doesn't hold the latest text of/);
  assert.ok(rules.length < INSTRUCTIONS_CAP, `${rules.length} characters`);
});

test("an agent's rules and its agent-work skill say how it writes its handoff, and only the manager's rules make a decision's first sentence its headline", async () => {
  const { kit, threadId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  const skill = readFileSync(join(import.meta.dirname, "..", "..", "skills", "agent-work", "SKILL.md"), "utf8").replace(/\s+/g, " ").replaceAll("**", "");
  const agentRules = kit.configurationFor(agentThreadId, {}).instructions ?? "";
  for (const [copy, text] of Object.entries({ rules: agentRules, "agent-work": skill })) {
    for (const direction of [
      /How you write your handoff/,
      /summary is the round's headline: what changed, in plain words, with the change in its first 50 characters\. Don't open it with your status or "I"/,
      /Each item is one fact\. Its first sentence stands alone and fits a line \(aim for 160 characters\)/,
      /Evidence is one item per done-criterion, opening "Criterion N:"/,
      /never repeat an item in two lists/,
      /Make it short by cutting content, not grammar/,
    ]) assert.match(text, direction, copy);
  }

  const headline = /When you record a decision, its first sentence is its headline, at most 120 characters: the feed shows that line and folds the rest\./;
  const managerRules = kit.configurationFor(threadId, {}).instructions ?? "";
  assert.match(managerRules, headline);
  assert.doesNotMatch(agentRules, headline);
});

test("the rules and both skills end a wake that changes nothing for the user with crew_end_turn and no words, never a token reply", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");
  const skill = (name: string) => readFileSync(join(import.meta.dirname, "..", "..", "skills", name, "SKILL.md"), "utf8").replace(/\s+/g, " ");

  const copies = { rules: kit.configurationFor(threadId, {}).instructions ?? "", "regional-manager": skill("regional-manager"), "crew-board": skill("crew-board") };
  for (const [copy, text] of Object.entries(copies)) {
    assert.match(text, /crew_end_turn`? (with|and) a one-line reason, and (the manager )?writes? nothing/, copy);
    assert.doesNotMatch(text, /Noted\.|a few words/, copy);
  }
});

test("a manager with a chat and one without each read the rules on voice, issue links, staying quiet and a decision's headline exactly once", async () => {
  const { kit, threadId: threadOnly } = await coordinating();
  const chatted = await coordinating({ verify: false });
  await chatted.kit.chatOn(chatted.coordinatorId);

  const rules = { "thread only": kit.configurationFor(threadOnly, {}).instructions ?? "", chat: chatted.kit.configurationFor(chatted.threadId, {}).instructions ?? "" };
  for (const [manager, text] of Object.entries(rules)) {
    assert.ok(text.includes(WRITING_HEADING), manager);
    for (const rule of [
      "Write like a senior engineer in chat: plain words and contractions, with no greetings, emojis, filler phrases or hype.",
      "Name an issue to the user by its link, in the form crew_catch_up's Board gives with one issue",
      "Stay quiet when nothing changed for the user.",
      "When you record a decision, its first sentence is its headline",
    ]) assert.equal(text.split(rule).length - 1, 1, `${manager}: ${rule}`);
  }
  assert.match(rules.chat, /A message of theirs that needs no answer \("thanks"\) gets no crew_reply either/);
  assert.doesNotMatch(rules["thread only"], /\("thanks"\)/, "the chat's own part stays in its rules");
  assert.match(rules["thread only"], /In this thread an issue's link also opens the issue beside your Board\./);
  assert.doesNotMatch(rules.chat, /beside your Board/, "the thread's own part stays in its rules");
});

test("its first session, before any bind, is configured from its unbound ticket", async () => {
  const kit = harness({ created: false, answer: "lost" });
  await assert.rejects(kit.startManager("Migrate the webhook service"));

  assert.deepEqual(kit.configurationFor("thr_1", kit.metadataOf("thr_1")).tools, COORDINATOR_TOOLS);
});

for (const [label, metadata] of [
  ["an invented ticket", { ticket: "00000000-0000-4000-8000-000000000000" }],
  ['{"role":"coordinator"}', { role: "coordinator" }],
] as const) {
  test(`a thread whose metadata holds ${label} is offered no tools, and crew_catch_up refuses it`, async () => {
    const kit = harness();
    await kit.startManager("Migrate the webhook service");

    const configuration = kit.configurationFor("thr_forged", metadata);
    assert.deepEqual(configuration.tools, []);
    assert.ok(!configuration.skills.includes("regional-manager"));
    assert.equal(configuration.instructions, undefined);

    const result = await kit.call("crew_catch_up", {}, "thr_forged");
    assert.ok(isRefusal(result));
    assert.doesNotMatch(textOf(result), /webhook/);
  });
}

test("a bound ticket copied into another thread grants it nothing", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");

  assert.deepEqual(kit.configurationFor("thr_fork", kit.metadataOf(threadId)).tools, []);
  assert.ok(isRefusal(await kit.call("crew_memory_read", { file: "GOAL.md" }, "thr_fork")));
});

test("crew_catch_up returns the goal the user typed and the seeded rules whole, and names the other seeded files", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");

  const text = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(text, /## GOAL\.md \(version \w+\)\n\nMigrate the webhook service/);
  assert.ok(text.includes(`## RULES.md (version ${/^## RULES\.md \(version (\w+)\)$/m.exec(text)?.[1]})\n\n${SEEDS["RULES.md"].trim()}`), text);
  assert.match(text, /\nNot shown: MEMORY\.md \([\d,]+ characters\), NOTES\.md \([\d,]+ characters\), CREW\.md \([\d,]+ characters\)\./);
});

test("crew_memory_read reads one file, and says so when there is none", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");

  assert.match(textOf(await kit.call("crew_memory_read", { file: "GOAL.md" }, threadId)), /Migrate the webhook service/);
  const missing = await kit.call("crew_memory_read", { file: "notes/api.md" }, threadId);
  assert.ok(isRefusal(missing));
  assert.match(textOf(missing), /no memory file named notes\/api\.md/);
});

test("crew_memory_read rejects a name outside the memory folder or not markdown", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");

  for (const file of ["../x.md", "/etc/passwd.md", "notes.txt", "notes/../../data.md"]) {
    await assert.rejects(kit.call("crew_memory_read", { file }, threadId), /memory file is a \.md path inside the memory folder/, file);
  }
});

test("an agent thread is offered crew_memory_read, issue_comment, agent_ask_user, agent_handoff, its skill and its rules, and nothing else", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");
  const { agentThreadId } = await startedAgent(kit, threadId);

  const configuration = kit.configurationFor(agentThreadId, {});
  assert.deepEqual(configuration.tools, ["crew_memory_read", "issue_comment", "agent_ask_user", "agent_handoff"]);
  assert.deepEqual(configuration.skills, ["crew-board", "agent-work"]);
  assert.ok(configuration.instructions?.startsWith("You are an agent, started by a regional manager"));
  assert.match(configuration.instructions ?? "", /Your work is your issue's brief and its done-criteria or questions, nothing else\./);
  assert.match(configuration.instructions ?? "", /The other memory files are your regional manager's context, not your instructions/);
});

test("an agent's rules tell it to ask the user with agent_ask_user and end its turn, never only in its chat, within bb's instructions cap", async () => {
  const { kit, threadId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  const rules = kit.configurationFor(agentThreadId, {}).instructions ?? "";

  assert.match(rules, /When you need the user, as when a command you were refused needs their approval or only they can make a choice, ask them with agent_ask_user, then end your turn: the question puts your issue under Needs you on their board, even once it is Done, and their answer wakes your regional manager, which is told to pass it on to you\./);
  assert.match(rules, /Never ask only in your chat and end your turn: nothing there reaches their board\./);
  assert.ok(rules.length < INSTRUCTIONS_CAP, `${rules.length} characters`);
});

test("an agent thread reads its regional manager's memory, and is refused the manager's tools", async () => {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");
  const { agentThreadId } = await startedAgent(kit, threadId);

  const read = await kit.call("crew_memory_read", { file: "GOAL.md" }, agentThreadId);
  assert.ok(!isRefusal(read));
  assert.match(textOf(read), /Migrate the webhook service/);

  for (const [tool, input] of [
    ["issue_create", { kind: "build", title: "More", description: "More work." }],
    ["agent_start", { issue: "WEB-1" }],
    ["crew_memory_write", { file: "NOTES.md", content: "# Taken over\n", baseVersion: null }],
    ["crew_catch_up", {}],
  ] as const) {
    const result = await kit.call(tool, input, agentThreadId);
    assert.ok(isRefusal(result), tool);
    assert.match(textOf(result), new RegExp(`${tool} is refused`));
  }
  const role = kit.store.roleOfThread(threadId);
  assert.equal(role?.kind, "coordinator");
  assert.equal(kit.store.issues(role.coordinatorId).length, 1, "the agent filed no issue");
  assert.equal(kit.store.agents(role.coordinatorId).length, 1, "the agent started no agent");
  assert.match(textOf(await kit.call("crew_memory_read", { file: "NOTES.md" }, threadId)), /Nothing yet/);
});

test("a verifier reads in its rules, both kinds of first message, issue_verdict's instructions and its skill that a criterion it can't check as written is unverifiable, never passed on a nearby fact", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const criterion = "A recovery agent finds marker.txt at the pushed head";
  const { agentThreadId } = await startedAgent(kit, threadId, { doneCriteria: [criterion] });
  await kit.call("agent_handoff", { status: "done", summary: "Pushed the marker", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  const verdict = kit.store.latestHandoff(coordinatorId, agentIdSchema.parse("a1"))?.check?.verdict;
  const verifier = verdict?.state === "running" ? verdict.verifierThreadId : assert.fail("no verifier running");
  const finalCheck = finalCheckBrief({ id: issueIdSchema.parse("WEB-1"), title: "Recovery", description: "Recover a lost sandbox.", brief: null, decisions: [] }, { criteria: [criterion], subject: { kind: "final", defaultBranch: "main", merged: [issueIdSchema.parse("WEB-2")] } }, [], null);
  const skill = readFileSync(join(import.meta.dirname, "..", "..", "skills", "verifying", "SKILL.md"), "utf8").replace(/\s+/g, " ");

  const rule = "A criterion you can't check as it is written, as when it names a step that hasn't happened yet, is unverifiable, with why as its evidence: never pass it on a nearby fact you could check.";
  const read = {
    rules: kit.configurationFor(verifier, {}).instructions,
    handoffCheck: kit.thread(verifier).spawnedWith.prompt,
    finalCheck,
    issue_verdict: kit.tools().find(({ name }) => name === "issue_verdict")?.instructions,
    skill,
  };
  for (const [where, text] of Object.entries(read)) assert.ok(text?.includes(rule), `${where} lacks the rule`);
});


test("a regional manager's rules tell it to set jira on an issue started from a Jira ticket, with a link it composes from the site RULES.md records, asking the user once when there is none", async () => {
  const { kit, threadId } = await coordinating();
  const rules = kit.configurationFor(threadId, {}).instructions ?? "";
  assert.match(rules, /When the user starts work from a Jira ticket \("let's work on ABC-1234"\), set jira on its issue with issue_create or issue_update/);
  assert.match(rules, /its link, which you compose as <site>\/browse\/<KEY>/);
  assert.match(rules, /The Jira site is in RULES\.md; when it names none, ask the user once for it with crew_ask_user and record their answer there as a dated line\./);
  assert.ok(rules.length < INSTRUCTIONS_CAP, `${rules.length} characters`);
});

test("a regional manager's rules tell it to record an answer the user gave in its thread or a comment, with its source and only their words, and to withdraw a moot question", async () => {
  const { kit, threadId } = await coordinating();
  const rules = kit.configurationFor(threadId, {}).instructions ?? "";
  assert.match(rules, /When the user answers one of your questions in your thread or in a comment instead, record it with crew_record_answer: their words, and where they gave it \("chat", or the comment's id\)\./);
  assert.match(rules, /Never record an answer they didn't give\./);
  assert.match(rules, /Withdraw a question that's moot, superseded or decided otherwise, with crew_withdraw_question and a one-line reason\./);
  assert.ok(rules.length < INSTRUCTIONS_CAP, `${rules.length} characters`);
});

test("a manager with a chat is told the user reads it only through crew_reply, within bb's instructions cap; its chat, which runs no model, is offered nothing", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);

  const rules = kit.configurationFor(threadId, {}).instructions ?? "";
  assert.ok(rules.startsWith("You are a regional manager:"));
  assert.match(rules, /## How you reach the user\n- This thread is your work thread\. The user talks to you in a separate chat and can open this thread from it, but nothing you write here reaches the chat[^\n]*only through crew_reply, one message per turn/);
  assert.equal(rules.split(WRITING_HEADING).length - 1, 1, "one section on writing to the user: the chat's");
  assert.match(rules, /Answer a message of theirs with one crew_reply/);
  const summaryRule = /summary is all the user reads unless they choose more[^\n]*/.exec(rules)?.[0] ?? assert.fail("no summary rule");
  assert.match(summaryRule, /the result and its main caveat, result first: a push and the sidebar show only the first 180 characters\. 300 as shown is the limit\./);
  assert.doesNotMatch(summaryRule, /about \d+ characters|not the aim/, "no aim under the limit");
  assert.doesNotMatch(summaryRule, /\bsentences?\b/, "the aim is characters, not a sentence count");
  assert.match(rules, /- Every crew_reply is a message of its own in the chat, in a turn of its own, which bb pushes to the user like any finished turn \(replies that land within a few seconds of each other may share one push\)\. Nothing you send is added to an earlier message\. So write only what needs the user/);
  assert.match(rules, /News from a wake posts as you send it, unless a message of the user's waits on your answer: then it waits, and posts after your answer, each crew_reply still a message of its own/);
  assert.match(rules, /A message's first 180 characters are its push and the sidebar's line\./);
  assert.doesNotMatch(rules, /\brows?\b|\bjoin|\bunread\b|\bnow: true\b|with about\b|Earlier|own push|Queued|spacing|at once\. While/, "no word of rows, joining, the unread list, now, about, a push of its own, spacing or Queued");
  assert.doesNotMatch(rules, /first line, its push|summary, which is its push/, "the whole summary is no longer the push");
  assert.doesNotMatch(rules, /one line over the updates that go out together/, "news never waits for a read, so no line over it is asked for");
  assert.match(rules, /is such a wake; so is an agent's progress, a failed check whose findings went back to its agent, and a verified handoff its agent still ships\./);
  assert.ok(rules.length < INSTRUCTIONS_CAP, `${rules.length} characters`);
  assert.deepEqual(kit.configurationFor(threadId, {}).tools, COORDINATOR_TOOLS, "the same tools as with no chat");
  assert.deepEqual(kit.configurationFor(chatThreadId, {}), { tools: [], skills: [] });
});
