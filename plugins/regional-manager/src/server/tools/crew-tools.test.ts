import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "../../../server.ts";
import { coordinatorContract } from "../../contract.ts";
import { agentIdSchema } from "../../model/agent/agent.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import { issueLinkMarkdown } from "../../model/issue/link/issue-link.ts";
import { memoryFileSchema } from "../../model/memory-file.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";
import type { Memory } from "../memory/memory-files.ts";
import { HEAD } from "../testing/fake-bb/environments.ts";
import { type FakePr } from "../testing/fake-forges.ts";
import { coordinating, startedAgent } from "../testing/flows.ts";
import { harness } from "../testing/harness.ts";
import { bbHttpError, isRefusal, ISSUE, issueIn, newSubmission, settled, textOf } from "../testing/helpers.ts";


const NOTES = memoryFileSchema.parse("NOTES.md");

const BLOCKED = { status: "blocked", summary: "Blocked", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };

async function started() {
  const kit = harness();
  const { threadId } = await kit.startManager("Migrate the webhook service");
  const role = kit.store.roleOfThread(threadId);
  assert.equal(role?.kind, "coordinator");
  return { kit, threadId, coordinatorId: role.coordinatorId, dir: kit.memory.of(role.coordinatorId).dir };
}

const versionIn = (text: string, file: string): string | undefined => new RegExp(`^## ${file.replace(".", "\\.")} \\(version (\\w+)\\)$`, "m").exec(text)?.[1];

test("a file written with crew_memory_write is named in the next catch-up, read whole with crew_memory_read, and in the board Memory's reads", async () => {
  const { kit, threadId, coordinatorId } = await started();
  const before = textOf(await kit.call("crew_memory_read", { file: "NOTES.md" }, threadId));

  const plan = "# Notes\n\n1. Inventory the endpoints\n";
  assert.match(textOf(await kit.call("crew_memory_write", { file: "NOTES.md", content: plan, baseVersion: versionIn(before, "NOTES.md") }, threadId)), /^Saved NOTES\.md, now version \w+\.$/);
  assert.equal(textOf(await kit.call("crew_memory_write", { file: "notes/api.md", content: "# API\n", baseVersion: null }, threadId)), `Saved notes/api.md, now version ${kit.memory.of(coordinatorId).read(memoryFileSchema.parse("notes/api.md")).text?.version}.`);

  const after = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(after, new RegExp(`\\nNot shown: MEMORY\\.md \\([\\d,]+ characters\\), NOTES\\.md \\(${plan.length} characters\\), CREW\\.md \\([\\d,]+ characters\\)\\.`), "its own write named by size, not shown again");
  assert.match(after, /\nOther files: notes\/api\.md\./);
  assert.match(textOf(await kit.call("crew_memory_read", { file: "NOTES.md" }, threadId)), /## NOTES\.md \(version \w+\)\n\n# Notes\n\n1\. Inventory the endpoints/);

  const long = `# Log\n\n${"Delivered once. ".repeat(400)}`;
  await kit.call("crew_memory_write", { file: "notes/log.md", content: long, baseVersion: null }, threadId);
  const files = kit.memory.of(coordinatorId);
  assert.deepEqual((await kit.rpc.memoryList({ coordinatorId })).files.slice(-2), [
    { file: "notes/api.md", preview: "# API\n", modifiedAt: files.modifiedAt(memoryFileSchema.parse("notes/api.md")) },
    { file: "notes/log.md", preview: long.slice(0, 1_000), modifiedAt: files.modifiedAt(memoryFileSchema.parse("notes/log.md")) },
  ]);
  assert.equal((await kit.rpc.memoryRead({ coordinatorId, file: NOTES })).text?.content, plan);
  assert.deepEqual(kit.memoryWrites().slice(-2), [coordinatorId, coordinatorId], "each write refreshes the editor");
});

test("a Coordinator write from before the user's save is refused with the user's text, and its merge then saves", async () => {
  const { kit, threadId, coordinatorId, dir } = await started();
  const read = versionIn(textOf(await kit.call("crew_memory_read", { file: "NOTES.md" }, threadId)), "NOTES.md");
  const userRead = (await kit.rpc.memoryRead({ coordinatorId, file: NOTES })).text;
  assert.equal(userRead?.version, read);
  const saved = await kit.rpc.memoryWrite({ coordinatorId, file: NOTES, content: "# Notes\n\n1. The user's step\n", baseVersion: read ?? null });
  assert.equal(saved.outcome, "saved");

  const refused = await kit.call("crew_memory_write", { file: "NOTES.md", content: "# Notes\n\n1. The Coordinator's step\n", baseVersion: read }, threadId);
  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), /changed since you read it/);
  assert.match(textOf(refused), /## NOTES\.md \(version \w+\)\n\n# Notes\n\n1\. The user's step/);
  assert.equal(readFileSync(join(dir, "NOTES.md"), "utf8"), "# Notes\n\n1. The user's step\n");

  const merged = "# Notes\n\n1. The user's step\n2. The Coordinator's step\n";
  assert.ok(!isRefusal(await kit.call("crew_memory_write", { file: "NOTES.md", content: merged, baseVersion: versionIn(textOf(refused), "NOTES.md") }, threadId)));
  assert.equal(readFileSync(join(dir, "NOTES.md"), "utf8"), merged);
});

test("the editor's save from a stale read is refused too, and the Coordinator's text is kept", async () => {
  const { kit, threadId, coordinatorId, dir } = await started();
  const userRead = (await kit.rpc.memoryRead({ coordinatorId, file: NOTES })).text;
  await kit.call("crew_memory_write", { file: "NOTES.md", content: "# Notes\n\nThe Coordinator's plan\n", baseVersion: userRead?.version ?? null }, threadId);

  const outcome = await kit.rpc.memoryWrite({ coordinatorId, file: NOTES, content: "# Notes\n\nThe user's plan\n", baseVersion: userRead?.version ?? null });
  assert.equal(outcome.outcome, "conflict");
  assert.equal(outcome.outcome === "conflict" ? outcome.current.text?.content : undefined, "# Notes\n\nThe Coordinator's plan\n");
  assert.equal(readFileSync(join(dir, "NOTES.md"), "utf8"), "# Notes\n\nThe Coordinator's plan\n");
});

test("crew_memory_write from a thread that is not a Coordinator is refused and writes nothing", async () => {
  const { kit, coordinatorId, dir } = await started();
  const plan = readFileSync(join(dir, "NOTES.md"), "utf8");

  for (const file of ["NOTES.md", "notes/api.md"]) {
    const result = await kit.call("crew_memory_write", { file, content: "# Taken over\n", baseVersion: null }, "thr_forged");
    assert.ok(isRefusal(result));
    assert.match(textOf(result), /crew_memory_write is refused/);
  }
  assert.equal(readFileSync(join(dir, "NOTES.md"), "utf8"), plan);
  assert.deepEqual(kit.memory.of(coordinatorId).list(), ["MEMORY.md", "GOAL.md", "NOTES.md", "RULES.md", "CREW.md"]);
});

test("crew_memory_write and the editor's save reject a name outside the memory folder or not markdown", async () => {
  const { kit, threadId, coordinatorId } = await started();

  for (const file of ["../x.md", "/etc/x.md", "notes.txt", "notes/../../data.md"]) {
    await assert.rejects(kit.call("crew_memory_write", { file, content: "x", baseVersion: null }, threadId), /memory file is a \.md path inside the memory folder/, file);
    assert.equal(coordinatorContract.memoryWrite.input.safeParse({ coordinatorId, file, content: "x", baseVersion: null }).success, false, file);
  }
});

test("the Memory editor's reads and writes refuse a coordinating thread that was never started", async () => {
  const { kit } = await started();
  const unknown = { coordinatorId: coordinatorIdSchema.parse("00000000-0000-4000-8000-000000000000") };

  assert.throws(() => kit.rpc.memoryList(unknown), /no started regional manager/);
  assert.throws(() => kit.rpc.memoryWrite({ ...unknown, file: NOTES, content: "x", baseVersion: null }), /no started regional manager/);
});

test("a catch-up past its budget names the file the user edited, and its update says to read it", async () => {
  const { kit, threadId, coordinatorId } = await started();
  const notes = (await kit.rpc.memoryRead({ coordinatorId, file: NOTES })).text;
  assert.equal((await kit.rpc.memoryWrite({ coordinatorId, file: NOTES, content: "x".repeat(45_000), baseVersion: notes?.version ?? null })).outcome, "saved");

  const text = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(text, /## GOAL\.md \(version \w+\)/);
  assert.doesNotMatch(text, /## NOTES\.md/);
  assert.match(text, /### The user edited NOTES\.md\n\nAt [^\n]+ This catch-up doesn't hold its text, to stay short: read it with crew_memory_read\./);
  assert.match(text, /\nNot shown: MEMORY\.md \([\d,]+ characters\), NOTES\.md \(45,000 characters\), CREW\.md/);
});

const boardIn = (text: string): string => text.split("\n\n## Board\n\n")[1]?.split("\n\n## Decisions\n\n")[0] ?? assert.fail(`no board in: ${text}`);
const rowsIn = (board: string): string[] => board.split("\n").filter((line) => /^ *- /.test(line));
const RESEARCH = { kind: "research", title: "Pick a card vault", description: "Which vault fits our PCI scope.", brief: "Compare Vault and KMS.", doneCriteria: [] };
const REPORTED = { status: "done", summary: "Vault fits", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], report: "## Recommendation\n\nVault." };

async function openAndClosed() {
  const { kit, threadId, coordinatorId } = await coordinating();
  const call = async (tool: string, input: object) => textOf(await kit.call(tool, input, threadId));
  await call("issue_create", { ...ISSUE, title: "Card vault" });
  const { agentThreadId } = await startedAgent(kit, threadId, { title: "Vault schema", parent: "WEB-1" });
  await call("issue_create", { ...ISSUE, title: "Vault client", parent: "WEB-1" });
  await call("issue_update", { id: "WEB-3", status: "canceled" });
  const researcher = await startedAgent(kit, threadId, RESEARCH);
  await kit.call("agent_handoff", REPORTED, researcher.agentThreadId);
  await kit.idle(researcher.agentThreadId, "Handed off.");
  await settled();
  await call("issue_create", { ...ISSUE, title: "Dead letters", status: "backlog" });
  await call("issue_create", { ...ISSUE, title: "Replay" });
  await call("issue_update", { id: "WEB-6", status: "canceled" });
  await call("crew_catch_up", {});
  const freshCatchUp = async () => {
    kit.compactContext(threadId);
    return call("crew_catch_up", {});
  };
  return { kit, threadId, coordinatorId, call, freshCatchUp, agentThreadId };
}

test("a catch-up lists every open issue, each open sub-issue under its parent, and no closed one; 20 more filed and canceled change only its Closed line", async () => {
  const { call, freshCatchUp, agentThreadId } = await openAndClosed();
  const before = await freshCatchUp();
  const board = boardIn(before);
  assert.deepEqual(rowsIn(board), [
    '- WEB-1 "Card vault" (Build; parent): 0/1 done',
    `  - WEB-2 "Vault schema" (Build; In progress; a1, @thread:${agentThreadId}): Working`,
    '- WEB-5 "Dead letters" (Build)',
  ]);
  assert.ok(board.includes("### In progress (1)\n- WEB-1 ") && board.includes("### Backlog (1)\n- WEB-5 "), board);
  assert.ok(board.includes("\n\nClosed: 1 Done, 2 Canceled. Find any issue, open or closed, with issue_search.\n\nReady: none."), board);
  assert.doesNotMatch(board, /WEB-[346]\b|### (Done|Canceled)/);

  for (let i = 0; i < 20; i++) {
    const filed = await call("issue_create", { ...ISSUE, title: `Spike ${i}` });
    await call("issue_update", { id: issueIn(filed), status: "canceled" });
  }
  const after = await freshCatchUp();
  assert.equal(after.replace("Closed: 1 Done, 22 Canceled.", "Closed: 1 Done, 2 Canceled."), before);
  assert.match(after, /\nClosed: 1 Done, 22 Canceled\. /);

  assert.match(await call("issue_search", { query: "WEB-6" }), /- WEB-6 "Replay" \(Build, Canceled\)/);
  assert.match(await call("issue_read", { id: "WEB-99" }), /^You have no issue WEB-99\. crew_catch_up lists your open issues, and issue_search finds any, open or closed\./);
});

test("a sub-issue reopened under its canceled parent sits in its own lane naming the parent, and the parent stays unlisted", async () => {
  const { call, freshCatchUp } = await openAndClosed();
  assert.match(await call("agent_stop", { agent: "a1" }), /^a1 is stopped/);
  await call("issue_update", { id: "WEB-2", status: "canceled" });
  await call("issue_update", { id: "WEB-1", status: "canceled" });
  assert.deepEqual(rowsIn(boardIn(await freshCatchUp())), ['- WEB-5 "Dead letters" (Build)']);
  await call("issue_update", { id: "WEB-3", status: "todo" });
  const board = boardIn(await freshCatchUp());
  assert.deepEqual(rowsIn(board), ['- WEB-3 "Vault client" (Build; Todo, under WEB-1)', '- WEB-5 "Dead letters" (Build)']);
  assert.ok(board.includes('### Todo (1)\n- WEB-3 "Vault client" (Build; Todo, under WEB-1)\n'), board);
  assert.doesNotMatch(board, /### Canceled|WEB-1 "/);
});

test("a catch-up gives the form of an issue's link once, as issueLinkMarkdown writes it, and its rows no link, branch or parent link", async () => {
  const { coordinatorId, call } = await openAndClosed();
  const board = boardIn(await call("crew_catch_up", {}));
  const links = [...board.matchAll(/\[[^\]]+\]\([^)]+\)/g)].map(([link]) => link);
  assert.deepEqual(links, [issueLinkMarkdown("regional-manager", { coordinatorId, issueId: issueIdSchema.parse("WEB-1") })]);
  assert.ok(board.startsWith(`Name an issue to the user by its link: ${links[0]} for WEB-1, the same with any other id.\n\n`), board);
  for (const row of rowsIn(board)) assert.doesNotMatch(row, /; link:|on branch|under \[/);
});

test("a closed issue a question still waits on stays under Needs you, a sub-issue too, and counts as closed", async () => {
  const { call } = await openAndClosed();
  assert.match(await call("crew_ask_user", { question: "Keep the replay log?", options: ["Keep", "Drop"], issue: "WEB-6" }), /^Asked the user d1/);
  const board = boardIn(await call("crew_catch_up", {}));
  assert.ok(board.includes('### Needs you (1)\n- WEB-6 "Replay" (Build): Canceled; needs you: Keep the replay log?\n'), board);
  assert.match(board, /\nClosed: 1 Done, 2 Canceled\. /);

  await call("crew_ask_user", { question: "Revive the vault client?", options: ["Yes", "No"], issue: "WEB-3" });
  const both = boardIn(await call("crew_catch_up", {}));
  assert.ok(both.includes('### Needs you (2)\n- WEB-3 "Vault client" (Build; Canceled, under WEB-1): Canceled; needs you: Revive the vault client?\n- WEB-6 '), both);
  assert.doesNotMatch(both, /### Canceled/, "a canceled sub-issue a question waits on is under Needs you alone");
  assert.equal(rowsIn(both).filter((row) => row.includes("WEB-3 ")).length, 1);
});

test("a catch-up shows GOAL.md and RULES.md whole with their versions, and names the other files by size without one, and counts reports", async () => {
  const { kit, coordinatorId, call, freshCatchUp } = await openAndClosed();
  await call("crew_memory_write", { file: "notes/api.md", content: "# API\n", baseVersion: null });
  await call("crew_memory_write", { file: "reports/WEB-0.md", content: "# Old report\n", baseVersion: null });
  const files = kit.memory.of(coordinatorId);
  const read = (name: string) => files.read(memoryFileSchema.parse(name)).text ?? assert.fail(`no ${name}`);

  const text = await freshCatchUp();
  const memory = text.slice(text.indexOf("\n## GOAL.md"));
  for (const name of ["GOAL.md", "RULES.md"]) assert.ok(memory.includes(`\n## ${name} (version ${read(name).version})\n\n${read(name).content.trim()}\n`), name);
  const size = (name: string) => `${name} (${read(name).content.length.toLocaleString("en")} characters)`;
  assert.ok(memory.includes(`\n## Your other memory files\n\nNot shown: ${size("MEMORY.md")}, ${size("NOTES.md")}, ${size("CREW.md")}. Read one with crew_memory_read before you rely on it or write it`), memory);
  assert.doesNotMatch(text, /(MEMORY|NOTES|CREW)\.md \(version/);
  for (const name of ["MEMORY.md", "NOTES.md", "CREW.md"]) assert.ok(!text.includes(read(name).version), `${name}'s version`);
  assert.ok(memory.includes("\n\nOther files: notes/api.md.\n\nreports/ holds 2 research reports: issue_search and issue_read name each issue's."), memory);
});

const sectionOf = (files: Memory, name: string): string => {
  const text = files.read(memoryFileSchema.parse(name)).text ?? assert.fail(`no ${name}`);
  return `\n## ${name} (version ${text.version})\n\n${text.content.trim()}`;
};

const versionOf = (files: Memory, name: string): string => files.read(memoryFileSchema.parse(name)).text?.version ?? assert.fail(`no ${name}`);

const givesWhole = (text: string, files: Memory, names: readonly string[]): boolean => names.every((name) => text.includes(sectionOf(files, name)));

test("a context's first catch-up gives GOAL.md and RULES.md whole, a later one only their versions, and one after RULES.md changes gives it whole again", async () => {
  const { kit, threadId, coordinatorId } = await started();
  const files = kit.memory.of(coordinatorId);
  const catchUp = async () => textOf(await kit.call("crew_catch_up", {}, threadId));

  assert.ok(givesWhole(await catchUp(), files, ["GOAL.md", "RULES.md"]), "the session's first");
  const second = await catchUp();
  assert.ok(second.includes(`\n## Unchanged: GOAL.md (version ${versionOf(files, "GOAL.md")}), RULES.md (version ${versionOf(files, "RULES.md")})\n\nAn earlier catch-up gave them whole since your context last started or was compacted, so they aren't repeated`), second);
  assert.doesNotMatch(second, /\n## (GOAL|RULES)\.md \(version/);
  assert.match(second, /\nNot shown: MEMORY\.md \([\d,]+ characters\), NOTES\.md \([\d,]+ characters\), CREW\.md \([\d,]+ characters\)\./, "the unchanged files aren't named twice");

  const rules = "# Rules\n\n- Ask before merging anything.\n";
  await kit.call("crew_memory_write", { file: "RULES.md", content: rules, baseVersion: versionOf(files, "RULES.md") }, threadId);
  const afterWrite = await catchUp();
  assert.ok(givesWhole(afterWrite, files, ["RULES.md"]) && afterWrite.includes(rules.trim()), afterWrite);
  assert.ok(afterWrite.includes(`\n## Unchanged: GOAL.md (version ${versionOf(files, "GOAL.md")})\n\nAn earlier catch-up gave it whole`), afterWrite);
  assert.ok(!givesWhole(await catchUp(), files, ["RULES.md"]), "and then only its version");

  const saved = await kit.rpc.memoryWrite({ coordinatorId, file: memoryFileSchema.parse("RULES.md"), content: `${rules}- Never push to main.\n`, baseVersion: versionOf(files, "RULES.md") });
  assert.equal(saved.outcome, "saved");
  const afterUserEdit = await catchUp();
  assert.ok(givesWhole(afterUserEdit, files, ["RULES.md"]), afterUserEdit);
  assert.match(afterUserEdit, /### The user edited RULES\.md\n\nAt [^\n]+ Its text, as it is now, is under RULES\.md below\./);
});

test("after the manager's context is compacted, by its compacting wake, by bb or the user, or by Codex on its own, or its session starts again, its next catch-up gives GOAL.md and RULES.md whole and lists the Backlog", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const files = kit.memory.of(coordinatorId);
  const catchUp = async () => textOf(await kit.call("crew_catch_up", {}, threadId));
  const retries = await startedAgent(kit, threadId, { title: "Add retries" });
  const docs = await startedAgent(kit, threadId, { title: "Docs" });
  await kit.call("issue_create", { ...ISSUE, title: "Dead letters", status: "backlog" }, threadId);
  const wholeAgain = (text: string) => givesWhole(text, files, ["GOAL.md", "RULES.md"]) && rowsIn(boardIn(text)).some((row) => row.includes('"Dead letters"'));
  assert.ok(wholeAgain(await catchUp()));
  assert.ok(!wholeAgain(await catchUp()), "a later catch-up in the same context");

  kit.thread(threadId).status = "idle";
  kit.thread(threadId).usage = { usedTokens: 150_000, modelContextWindow: 258_400 };
  await kit.call("agent_handoff", { ...BLOCKED, summary: "Needs a staging key" }, retries.agentThreadId);
  await settled();
  assert.deepEqual([kit.sent().at(-1)?.compactFirst, kit.delivered(threadId).at(-1)], [true, "/compact"], "the plugin's wake compacts first");
  await kit.dispatch(kit.queued(threadId)[0] ?? assert.fail("no doorbell queued"));
  assert.ok(wholeAgain(await catchUp()), "the first catch-up after the plugin compacted it");
  assert.ok(!wholeAgain(await catchUp()));

  kit.compactContext(threadId);
  assert.ok(wholeAgain(await catchUp()), "the first after bb or the user compacted it");
  assert.ok(!wholeAgain(await catchUp()));

  kit.compactContext(threadId, "item");
  assert.ok(wholeAgain(await catchUp()), "the first after Codex compacted it, which bb logs only as a completed contextCompaction item");
  assert.ok(!wholeAgain(await catchUp()));

  kit.endSession(threadId);
  kit.thread(threadId).status = "idle";
  kit.thread(threadId).usage = null;
  await kit.call("agent_handoff", { ...BLOCKED, summary: "Needs the style guide" }, docs.agentThreadId);
  await settled();
  assert.equal(kit.sent().at(-1)?.compactFirst, undefined);
  assert.ok(wholeAgain(await catchUp()), "the first in a new session");
  assert.ok(!wholeAgain(await catchUp()));
});

test("when the plugin can't tell whether the context is new or compacted, every catch-up gives GOAL.md and RULES.md whole and lists the Backlog", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const files = kit.memory.of(coordinatorId);
  const catchUp = async () => textOf(await kit.call("crew_catch_up", {}, threadId));
  await kit.call("issue_create", { ...ISSUE, title: "Dead letters", status: "backlog" }, threadId);
  const whole = (text: string) => givesWhole(text, files, ["GOAL.md", "RULES.md"]) && !text.includes("## Unchanged") && rowsIn(boardIn(text)).some((row) => row.includes('"Dead letters"'));
  assert.ok(whole(await catchUp()));

  kit.turnEvents.failType = { type: "thread/identity", error: bbHttpError(503, "service_unavailable", "bb is busy") };
  assert.ok(whole(await catchUp()), "bb's events can't be read");
  assert.ok(whole(await catchUp()), "nor on the next");
  kit.turnEvents.failType = null;
  assert.ok(whole(await catchUp()), "readable again, but no catch-up is known to have given them in this context");
  assert.ok(!whole(await catchUp()));

  kit.wrote(threadId, "Worked through the board.", { tools: 1_000 });
  assert.ok(whole(await catchUp()), "more items since the last catch-up than it reads to look for a compaction");
  kit.wrote(threadId, "Worked through the board.", { tools: 998 });
  assert.ok(!whole(await catchUp()), "as many as it reads, none a compaction");

  kit.thread(threadId).contextStarts.splice(0);
  assert.ok(whole(await catchUp()), "a thread that logs no session start");
  assert.ok(whole(await catchUp()));
});

test("a context's first catch-up that can't read the board leaves the next to list the Backlog and give GOAL.md and RULES.md whole", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const files = kit.memory.of(coordinatorId);
  await startedAgent(kit, threadId, { title: "Add retries" });
  await kit.call("issue_create", { ...ISSUE, title: "Dead letters", status: "backlog" }, threadId);
  kit.compactContext(threadId);
  kit.threadLists.failure = new Error("bb is restarting");
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /## Board\n\nCould not read your agents' threads from bb: bb is restarting\./);
  kit.threadLists.failure = null;
  const next = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.ok(givesWhole(next, files, ["GOAL.md", "RULES.md"]) && rowsIn(boardIn(next)).some((row) => row.includes('"Dead letters"')), next);
});

test("a catch-up after the first in its context counts the Backlog, pointing at issue_search, and lists Ready and every other lane whole", async () => {
  const { call, agentThreadId } = await openAndClosed();
  await call("issue_create", { ...ISSUE, title: "Replay again" });
  const board = boardIn(await call("crew_catch_up", {}));
  assert.deepEqual(rowsIn(board), ['- WEB-1 "Card vault" (Build; parent): 0/1 done', `  - WEB-2 "Vault schema" (Build; In progress; a1, @thread:${agentThreadId}): Working`, '- WEB-7 "Replay again" (Build)']);
  assert.ok(board.includes("### In progress (1)\n- WEB-1 ") && board.includes('### Todo (1)\n- WEB-7 "Replay again"'), board);
  assert.ok(board.includes("\n\n### Backlog (1)\nNot listed, to keep catch-up short: your first catch-up after your context starts or is compacted lists them. Find one with issue_search, by its words or id, and read it whole with issue_read.\n\nClosed: "), board);
  assert.ok(board.endsWith("\n\nReady: WEB-7."), board);
  assert.match(await call("issue_search", { query: "Dead letters" }), /- WEB-5 "Dead letters" \(Build, Backlog\)/, "the pointer finds it");
});

test("a file the user saves in the Memory editor is whole in the next catch-up, with its update, and only named in the one after", async () => {
  const { kit, threadId, coordinatorId } = await started();
  await kit.call("crew_catch_up", {}, threadId);
  const notes = (await kit.rpc.memoryRead({ coordinatorId, file: NOTES })).text;
  const content = "# Notes\n\n1. The user's step\n";
  const saved = await kit.rpc.memoryWrite({ coordinatorId, file: NOTES, content, baseVersion: notes?.version ?? null });
  const version = saved.outcome === "saved" ? saved.version : assert.fail("not saved");

  const next = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.match(next, /### The user edited NOTES\.md\n\nAt [^\n]+ Its text, as it is now, is under NOTES\.md below\. Merge into it before you write that file again\./);
  assert.ok(next.includes(`\n## NOTES.md (version ${version})\n\n# Notes\n\n1. The user's step\n`), next);
  assert.match(next, /\nNot shown: MEMORY\.md \([\d,]+ characters\), CREW\.md \([\d,]+ characters\)\./);

  const after = textOf(await kit.call("crew_catch_up", {}, threadId));
  assert.doesNotMatch(after, /## NOTES\.md|The user edited/);
  assert.ok(!after.includes(version), "no version without its text");
  assert.match(after, new RegExp(`\\nNot shown: MEMORY\\.md \\([\\d,]+ characters\\), NOTES\\.md \\(${content.length} characters\\), CREW\\.md`));
});

test("a file the user restores to the version a catch-up gave is whole again, NOTES.md and RULES.md alike, after the manager wrote another", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const files = kit.memory.of(coordinatorId);
  const catchUp = async () => textOf(await kit.call("crew_catch_up", {}, threadId));
  const userSaves = async (file: string, content: string) => {
    const saved = await kit.rpc.memoryWrite({ coordinatorId, file: memoryFileSchema.parse(file), content, baseVersion: versionOf(files, file) });
    assert.equal(saved.outcome, "saved");
  };
  await catchUp();
  await userSaves("NOTES.md", "# Notes\n\nLong term plan\n");
  await userSaves("RULES.md", "# Rules\n\n- Ask before merging anything.\n");
  assert.ok(givesWhole(await catchUp(), files, ["NOTES.md", "RULES.md"]));

  await kit.call("crew_memory_write", { file: "NOTES.md", content: "# Notes\n\nTemporary plan\n", baseVersion: versionOf(files, "NOTES.md") }, threadId);
  await kit.call("crew_memory_write", { file: "RULES.md", content: "# Rules\n\n- Merge freely.\n", baseVersion: versionOf(files, "RULES.md") }, threadId);
  await userSaves("NOTES.md", "# Notes\n\nLong term plan\n");
  await userSaves("RULES.md", "# Rules\n\n- Ask before merging anything.\n");
  const restored = await catchUp();
  assert.ok(givesWhole(restored, files, ["NOTES.md", "RULES.md"]) && restored.includes("Long term plan") && restored.includes("Ask before merging anything."), restored);
  assert.ok(!/## Unchanged: [^\n]*(NOTES|RULES)\.md/.test(restored), restored);
});

test("a quiet catch-up shaped like a long-running manager's (a parent of 10, 65 in Backlog, 150 closed, a 4,700-character RULES.md) is 3,000 characters or fewer, where its first is over 10,000", async (t) => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const call = async (tool: string, input: object) => textOf(await kit.call(tool, input, threadId));
  const titled = (words: string) => `${words}: ${"follow-ups from an earlier round of review findings and fixes".repeat(2)}`.slice(0, 80);
  await call("issue_create", { ...ISSUE, title: titled("The issue tab as an activity feed") });
  for (let i = 0; i < 10; i++) await call("issue_create", { ...ISSUE, title: titled(`Feed ${i}`), parent: "WEB-1", status: "backlog" });
  for (let i = 2; i < 9; i++) await call("issue_update", { id: `WEB-${i}`, status: "canceled" });
  for (let i = 0; i < 65; i++) await call("issue_create", { ...ISSUE, title: titled(`Backlog ${i}`), status: "backlog" });
  for (let i = 0; i < 150; i++) await call("issue_update", { id: issueIn(await call("issue_create", { ...ISSUE, title: titled(`Closed ${i}`) })), status: "canceled" });
  const files = kit.memory.of(coordinatorId);
  for (const [name, length] of [["GOAL.md", 1_000], ["RULES.md", 4_700], ["NOTES.md", 17_000], ["CREW.md", 6_000]] as const) {
    const file = memoryFileSchema.parse(name);
    files.write(file, `# ${name}\n\n${"2026-11-22 a standing rule in the user's words.\n".repeat(length)}`.slice(0, length), files.read(file).text?.version ?? null);
  }
  kit.compactContext(threadId);

  const first = await call("crew_catch_up", {});
  const quiet = await call("crew_catch_up", {});
  t.diagnostic(`first catch-up in its context: ${first.length} characters; quiet one after it: ${quiet.length}`);
  assert.equal(rowsIn(boardIn(first)).length, 1 + 3 + 65);
  assert.match(quiet, /^## Updates\n\nNothing new since your last catch-up\./);
  assert.match(quiet, /\n### Backlog \(65\)\nNot listed, /);
  assert.match(quiet, /\nClosed: 0 Done, 157 Canceled\. /);
  assert.equal(rowsIn(boardIn(quiet)).length, 1 + 3, "the Todo parent and its sub-issues stay listed");
  assert.ok(first.length > 10_000, `${first.length} characters`);
  assert.ok(quiet.length <= 3_000, `${quiet.length} characters`);
});

test("crew_end_turn repeats the manager's reason and says its turn is over, and leaves the thread running, unstopped and unmessaged", async () => {
  const { kit, threadId } = await started();
  const reason = "BBP-4's CI passed; its agent is still shipping it";
  const sent = kit.sent().length;

  const result = await kit.call("crew_end_turn", { reason }, threadId);

  assert.ok(!isRefusal(result));
  assert.equal(textOf(result), `${reason}\n\nYour turn is over. Write nothing more: no text, no whitespace and no other tool call.`);
  assert.equal(kit.thread(threadId).status, "active");
  assert.equal(kit.sent().length, sent);
});

test("crew_end_turn is the regional manager's alone: an agent and a verifier are refused it", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { agentThreadId } = await startedAgent(kit, threadId);
  await kit.call("agent_handoff", { status: "done", summary: "Did it", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  const verdict = kit.store.latestHandoff(coordinatorId, agentIdSchema.parse("a1"))?.check?.verdict;
  const verifierThreadId = verdict?.state === "running" ? verdict.verifierThreadId : assert.fail("no verifier running");

  for (const thread of [agentThreadId, verifierThreadId]) {
    assert.ok(!kit.configurationFor(thread, {}).tools.includes("crew_end_turn"), `${thread} is not offered it`);
    const result = await kit.call("crew_end_turn", { reason: "Nothing new" }, thread);
    assert.ok(isRefusal(result), thread);
    assert.match(textOf(result), /crew_end_turn is refused: only a regional manager can use it/);
  }
});

test("the plugin loads in the SDK's fake host, which checks every tool's parameters as bb does", () => {
  const { bb, harness: host } = createFakePluginHost();
  plugin(bb);
  assert.deepEqual(
    new Set(host.registrations.agentTools.map(({ name }) => name)),
    new Set(["crew_catch_up", "crew_memory_read", "crew_memory_write", "crew_remind", "crew_ask_user", "crew_record_answer", "crew_withdraw_question", "crew_end_turn", "crew_reply", "issue_create", "issue_update", "issue_read", "issue_search", "agent_start", "agent_message", "agent_stop", "agent_handoff", "agent_ask_user", "issue_comment", "issue_review", "issue_verdict"]),
  );
});

async function commentCaughtUp(kit: Awaited<ReturnType<typeof coordinating>>["kit"], threadId: string, coordinatorId: CoordinatorId, issueId: string, text: string) {
  await kit.call("crew_catch_up", {}, threadId);
  const { commentId } = await kit.rpc.commentIssue({ coordinatorId, issueId: issueIdSchema.parse(issueId), text, replyTo: null, submission: newSubmission() });
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  return { commentId, update: caughtUp.slice(caughtUp.indexOf("### "), caughtUp.indexOf("## Board")) };
}

const RELAY_WAIT =
  "Never relay while a check of its agent's handoff is in flight (Reviewing or Verifying, or a done handoff its agent made while its turn still runs): a message cuts across that check: its review is missed, or its verifier is stopped until the agent's turn ends. Read the agent's issue with issue_read just before you relay: it says when a check is in flight, and gives every comment on it whole, by its id. To relay later, set a reminder with crew_remind naming the issue and the comment's id, and relay once issue_read shows no check in flight.";
const IN_FLIGHT = "A check on its record is in flight: its verdict is still to come or to settle, or it waits for CI (see Its record). Message its agent only once it has settled: a message cuts across it.";
const DONE_HANDOFF = { status: "done", summary: "Retries land", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], headSha: HEAD };

test("the user's comment on an issue an agent holds offers a relay to that agent, naming the comment, and says to read the issue's check first", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue } = await startedAgent(kit, threadId);
  const { commentId, update } = await commentCaughtUp(kit, threadId, coordinatorId, issue, "Cap retries at five?");
  assert.ok(update.includes(`Nothing reaches a1 on its own: the user's comments come to you. Reply on the issue with issue_comment (issue "${issue}", replyTo "${commentId}")`), update);
  assert.ok(update.includes(`or, when it concerns a1's work, relay it to a1 with agent_message, quoting their words and naming ${commentId}, so it can answer on the issue. ${RELAY_WAIT}`), update);
  assert.ok(!textOf(await kit.call("issue_read", { id: issue }, threadId)).includes(IN_FLIGHT), "no check is in flight, as the read shows");
  assert.equal(textOf(await kit.call("agent_message", { agent: "a1", text: `The user asks (${commentId}): "Cap retries at five?"` }, threadId)), "Sent to a1.");
});

test("the user's comment on an issue whose done handoff's check is queued says not to relay now, though its agent's turn still runs", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await kit.call("agent_handoff", DONE_HANDOFF, agentThreadId);
  const { update } = await commentCaughtUp(kit, threadId, coordinatorId, issue, "Cap retries at five?");
  assert.ok(update.includes(`Don't relay it to a1 now: a check of its handoff is in flight, and a message cuts across it. Only if it concerns a1's work, relay it to a1`), update);
  assert.ok(update.includes(RELAY_WAIT), "a relay after the check, too, waits on a fresh issue_read");
  assert.ok(update.includes(`${issue} is Reviewing now, while its check is in flight.`), update);
  assert.ok(textOf(await kit.call("issue_read", { id: issue }, threadId)).includes(IN_FLIGHT), "the read the guidance names shows the check in flight");
});

test("the user's comment on an issue whose verdict waits for CI says not to relay, and issue_read shows the check in flight until CI settles it", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  kit.thread(threadId).status = "idle";
  const branch = kit.thread(agentThreadId).environmentBranchName ?? assert.fail("no branch");
  const pr: FakePr = { number: 44, state: "OPEN", isDraft: false, reviewDecision: null, head: HEAD, rollup: "PENDING", failed: [] };
  kit.github.prs.set(branch, pr);
  await kit.call("agent_handoff", { ...DONE_HANDOFF, prUrl: "https://github.com/acme/webhooks/pull/44" }, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  await kit.tick();
  const running = kit.store.latestHandoff(coordinatorId, agentIdSchema.parse("a1"))?.check?.verdict;
  const verifierThreadId = running?.state === "running" ? running.verifierThreadId : assert.fail("no verifier running");
  await kit.call("issue_verdict", { criteria: [{ criterion: 1, result: "pass", shows: "Ran it.", evidence: "$ npm test\n# pass 13" }], findings: [] }, verifierThreadId);
  await settled();
  const waiting = kit.store.latestHandoff(coordinatorId, agentIdSchema.parse("a1"))?.check?.verdict;
  assert.equal(waiting?.state === "returned" && waiting.settlement.kind, "waiting-for-ci");

  const { update } = await commentCaughtUp(kit, threadId, coordinatorId, issue, "Cap retries at five?");
  assert.ok(update.includes("Don't relay it to a1 now: a check of its handoff is in flight") && update.includes(`${issue} is Verifying now, while its check is in flight.`), update);
  assert.ok(textOf(await kit.call("issue_read", { id: issue }, threadId)).includes(IN_FLIGHT), "the fresh read shows it in flight too");

  kit.github.prs.set(branch, { ...pr, rollup: "SUCCESS" });
  await kit.tick();
  await settled();
  assert.ok(!textOf(await kit.call("issue_read", { id: issue }, threadId)).includes(IN_FLIGHT), "settled: the read no longer holds a relay back");
});

test("the user's comment while bb's thread list can't be read still says a check is in flight, and asks for a fresh issue_read before any relay", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await kit.call("agent_handoff", DONE_HANDOFF, agentThreadId);
  await kit.call("crew_catch_up", {}, threadId);
  await kit.rpc.commentIssue({ coordinatorId, issueId: issueIdSchema.parse(issue), text: "Cap retries at five?", replyTo: null, submission: newSubmission() });
  kit.threadLists.failure = new Error("HTTP 503: bb is restarting");
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, threadId));
  const update = caughtUp.slice(caughtUp.indexOf("### "), caughtUp.indexOf("## Board"));
  assert.ok(update.includes(`Where ${issue} stands, and whether an agent holds it, couldn't be read with the board, but a check on its record is in flight, so don't relay it to an agent now. ${RELAY_WAIT}`), update);
  kit.threadLists.failure = null;
  assert.ok(textOf(await kit.call("issue_read", { id: issue }, threadId)).includes(IN_FLIGHT), "the read it names shows the check in flight");
});

test("a relay put off for a check keeps the comment: once its catch-up is spent, issue_read gives it whole by its id, and a reminder can name it", async () => {
  const { kit, threadId, coordinatorId } = await coordinating();
  const { issue, agentThreadId } = await startedAgent(kit, threadId);
  await kit.call("agent_handoff", DONE_HANDOFF, agentThreadId);
  const text = "Cap retries at five.\n\nAnd log each one.";
  const { commentId } = await commentCaughtUp(kit, threadId, coordinatorId, issue, text);
  await kit.call("issue_comment", { issue, text: "Noted; I'll pass it on once the check is done.", replyTo: commentId }, threadId);
  assert.ok(!textOf(await kit.call("crew_catch_up", {}, threadId)).includes(text), "the update came once");

  const read = textOf(await kit.call("issue_read", { id: issue }, threadId));
  assert.ok(read.includes(`### Comments\n\n#### ${commentId}, the user's, at `), read);
  assert.ok(read.includes(`\n\n${text}\n\n#### m2, yours, at `) && read.includes(`, answering ${commentId}\n\nNoted; I'll pass it on once the check is done.`), read);
  assert.match(textOf(await kit.call("crew_remind", { note: `relay ${commentId} on ${issue} to a1 once its check settles`, at: "in 30m" }, threadId)), /^Set r1, due /);
});

test("the user's comment on an issue no agent holds points at the brief of the agent started on it, never at a relay", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const issue = issueIn(textOf(await kit.call("issue_create", ISSUE, threadId)));
  const { update } = await commentCaughtUp(kit, threadId, coordinatorId, issue, "Cap retries at five?");
  assert.ok(update.includes(`or put it in the brief of the agent you start on it. ${issue} is Todo now, and no agent holds it.`), update);
  assert.ok(!update.includes("agent_message"), update);
});

test("the user's comment on a parent points at the sub-issue it concerns, never at an agent of the parent, and that step works", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const parent = issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title: "Webhook delivery" }, threadId)));
  const sub = issueIn(textOf(await kit.call("issue_create", { ...ISSUE, parent }, threadId)));
  const { update } = await commentCaughtUp(kit, threadId, coordinatorId, parent, "Retries first, then dead letters.");
  assert.ok(update.includes("or put it in the brief of the sub-issue it concerns. An agent already on that sub-issue gets it only as a relay with agent_message") && update.includes("a parent has no agent of its own."), update);
  assert.ok(!update.includes("Nothing reaches") && !update.includes("the agent you start on it"), "no agent of the parent to relay to or start");
  assert.ok(!isRefusal(await kit.call("issue_update", { id: sub, brief: "Retries first, then dead letters (the user's comment)." }, threadId)));
});

test("the user's comment on a parent whose sub-issue has an agent: that agent answers on its own sub-issue, and the manager replies on the parent, as the update says", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const parent = issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title: "Webhook delivery" }, threadId)));
  const { issue: sub, agentThreadId } = await startedAgent(kit, threadId, { parent });
  const { commentId, update } = await commentCaughtUp(kit, threadId, coordinatorId, parent, "Retries first, then dead letters.");
  assert.ok(update.includes(`It can't comment on ${parent}: ask it to answer with issue_comment on its own sub-issue, and once its answer reaches you, reply to the user on ${parent} with issue_comment (replyTo "${commentId}").`), update);

  assert.equal(textOf(await kit.call("agent_message", { agent: "a1", text: "The user says: \"Retries first, then dead letters.\" Answer on your own issue." }, threadId)), "Sent to a1.");
  assert.match(textOf(await kit.call("issue_comment", { issue: sub, text: "Retries land first." }, agentThreadId)), /^Posted m2 on /);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), new RegExp(`${sub} "Add retries" \\(a1\\) commented: m2\n\nAt [^\n]+ In its own words:\n\nRetries land first\\.`));
  assert.match(textOf(await kit.call("issue_comment", { issue: parent, text: "Retries land first, then dead letters.", replyTo: commentId }, threadId)), /^Posted m3 on /);
});

test("the user's comment on a closed issue points at a new issue, never at an agent of it, and that step works", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  const issue = issueIn(textOf(await kit.call("issue_create", ISSUE, threadId)));
  await kit.call("issue_update", { id: issue, status: "canceled" }, threadId);
  const { update } = await commentCaughtUp(kit, threadId, coordinatorId, issue, "We still need retries, just later.");
  assert.ok(update.includes(`or file what it asks for as a new issue with issue_create. ${issue} is Canceled now, so no agent can start on it.`), update);
  assert.ok(!update.includes("agent_message") && !update.includes("the agent you start on it"), update);
  assert.match(textOf(await kit.call("issue_create", { ...ISSUE, title: "Retries, later" }, threadId)), /^Filed /);
});
