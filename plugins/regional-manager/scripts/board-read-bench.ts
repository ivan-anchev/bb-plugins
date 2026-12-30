import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";
import { coordinatorContract } from "../src/contract.ts";
import { decisionIdSchema } from "../src/model/decision.ts";
import { issueIdSchema } from "../src/model/issue/issue.ts";
import type { CoordinatorId } from "../src/model/role.ts";
import { createBoard } from "../src/server/board/board.ts";
import { createFeedReader } from "../src/server/feed/feed-reader.ts";
import { openStore } from "../src/server/store/store.ts";
import { APPEND_ONLY_MIGRATIONS } from "../src/server/store/migrations.ts";
import { HEAD } from "../src/server/testing/fake-bb/environments.ts";
import { coordinating } from "../src/server/testing/flows.ts";
import type { Storage } from "../src/server/testing/harness.ts";
import { settled, textOf, threadIn } from "../src/server/testing/helpers.ts";
import { memoryStorage } from "../src/server/testing/memory-storage.ts";

const USAGE = "usage: node scripts/board-read-bench.ts seed <file> [--issues 360] | read <file> [--manager <id>] [--reads 100] [--extra-decisions 2000]";
const { positionals, values } = parseArgs({ allowPositionals: true, options: { issues: { type: "string", default: "360" }, reads: { type: "string", default: "100" }, "extra-decisions": { type: "string", default: "2000" }, manager: { type: "string" } } });
const [mode, file] = positionals;
if (file === undefined) throw new Error(USAGE);

const ISSUES = Number(values.issues);
const READS = Number(values.reads);
const EXTRA_DECISIONS = Number(values["extra-decisions"]);

const CONTEXT = [
  "We have to choose where retries live before the **webhook** work can go on: the queue survives a restart, inline is simpler.",
  "",
  "| Option | Latency | Risk |",
  "| --- | --- | --- |",
  "| Queue | +40 ms | low |",
  "| Inline | +0 ms | medium |",
  "",
  ...Array.from({ length: 4 }, (_, i) => `- Point ${i + 1}: the delivery path has [a link](https://example.com/${i}) and \`code\` in it.`),
].join("\n");

const OPTION_DETAILS = ["Retries run from a **durable queue**.", "", "- survives a restart", "- costs one more table"].join("\n");

const LONG = (what: string): string => `${what}: ${"The retry path now backs off exponentially, capped at 30 seconds, and keeps the delivery id stable across attempts. ".repeat(3)}`;

const DONE = {
  status: "done",
  summary: "Retries land with backoff",
  did: Array.from({ length: 5 }, (_, i) => LONG(`Did ${i + 1}`).slice(0, 300)),
  evidence: Array.from({ length: 3 }, (_, i) => `Criterion ${i + 1}: \`node --test\` printed ℹ pass 42 and ℹ fail 0. ${LONG("Output").slice(0, 600)}`),
  concerns: [LONG("Concern").slice(0, 300)],
  deviations: [],
  findings: [LONG("Finding").slice(0, 300)],
  attachments: [],
  headSha: HEAD,
};

type Kit = Awaited<ReturnType<typeof coordinating>>["kit"];

async function seeded(storage: Storage): Promise<{ kit: Kit; threadId: string; coordinatorId: CoordinatorId }> {
  const run = await coordinating({ storage });
  const { kit, threadId, coordinatorId } = run;
  const call = async (tool: string, input: object, from = threadId): Promise<string> => textOf(await kit.call(tool, input, from));
  for (let n = 1; n <= ISSUES; n++) {
    const issue = /Filed ([A-Z]+-\d+)/.exec(await call("issue_create", { kind: "build", title: `Work ${n}`, description: LONG("Description"), brief: LONG("Brief"), doneCriteria: ["npm test passes", "The retry caps at 30 s", "CI passes"] }))?.[1] ?? assert.fail("not filed");
    if (n % 2 === 0) await asked(kit, coordinatorId, call, issue, n % 4 === 0);
    await settledAs(kit, coordinatorId, call, issue, n % 10);
  }
  return run;
}

async function asked(kit: Kit, coordinatorId: CoordinatorId, call: (tool: string, input: object) => Promise<string>, issue: string, answer: boolean): Promise<void> {
  const text = await call("crew_ask_user", { issue, question: `Where do retries live for ${issue}?`, context: CONTEXT, options: [{ label: "Queue", details: OPTION_DETAILS }, { label: "Inline", details: OPTION_DETAILS }, "Later"], recommended: "Queue" });
  const decisionId = decisionIdSchema.parse(/Asked the user (d\d+)/.exec(text)?.[1]);
  if (answer) await kit.rpc.answerDecision({ coordinatorId, decisionId, answer: "Queue" });
}

async function settledAs(kit: Kit, coordinatorId: CoordinatorId, call: (tool: string, input: object, from?: string) => Promise<string>, issue: string, shape: number): Promise<void> {
  if (shape === 9) return void (await call("issue_update", { id: issue, status: "backlog" }));
  if (shape === 7) return void (await call("issue_update", { id: issue, status: "canceled" }));
  const agentThreadId = threadIn(await call("agent_start", { issue }));
  if (shape === 8) return;
  if (shape === 6) await verified(kit, coordinatorId, call, issue, agentThreadId, "fail");
  await verified(kit, coordinatorId, call, issue, agentThreadId, "pass");
  await call("issue_update", { id: issue, status: "done" });
}

async function verified(kit: Kit, coordinatorId: CoordinatorId, call: (tool: string, input: object, from?: string) => Promise<string>, issue: string, agentThreadId: string, result: "pass" | "fail"): Promise<void> {
  await call("agent_handoff", DONE, agentThreadId);
  await kit.idle(agentThreadId, "Handed off.");
  await settled();
  const verdict = kit.store.record(coordinatorId, issueIdSchema.parse(issue)).at(-1)?.check?.verdict;
  const verifierThreadId = verdict?.state === "running" ? verdict.verifierThreadId : assert.fail(`${issue}'s verdict is ${verdict?.state}`);
  const criteria = [1, 2, 3].map((criterion) => ({ criterion, result: criterion === 1 ? result : "pass", shows: "Ran the suite.", evidence: LONG("Evidence").slice(0, 900) }));
  await call("issue_verdict", { criteria, findings: [], triage: [] }, verifierThreadId);
  await kit.idle(verifierThreadId, "Verdict returned.");
  await settled();
}

async function timed(label: string, reads: number, read: () => Promise<unknown>): Promise<number> {
  for (let i = 0; i < 20; i++) await read();
  const times: number[] = [];
  for (let i = 0; i < reads; i++) {
    const start = performance.now();
    await read();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const at = (q: number): string => (times[Math.min(times.length - 1, Math.floor(q * times.length))] ?? Number.NaN).toFixed(2);
  console.log(`${label}: p50 ${at(0.5)} ms, p90 ${at(0.9)} ms over ${reads} reads`);
  return Number(at(0.5));
}


async function seedInto(path: string): Promise<void> {
  const { db, storage } = memoryStorage();
  const start = performance.now();
  const { kit, coordinatorId } = await seeded(storage);
  const board = coordinatorContract.board.output.parse(await kit.rpc.board({ coordinatorId }));
  const statuses = new Map<string, number>();
  for (const { status } of board.issues) statuses.set(status, (statuses.get(status) ?? 0) + 1);
  console.log(`Seeded ${board.issues.length} issues and ${board.decisions.length} decisions in ${((performance.now() - start) / 1000).toFixed(1)} s: ${[...statuses].map(([status, count]) => `${count} ${status}`).join(", ")}`);
  db.pragma(`user_version = ${APPEND_ONLY_MIGRATIONS.length}`);
  db.prepare("VACUUM INTO ?").run(path);
}

async function readFrom(path: string): Promise<void> {
  const db = new Database(readFileSync(path));
  const applied = Number(db.pragma("user_version", { simple: true }));
  const store = openStore({ database: () => db, migrate: (handle, statements) => statements.slice(applied).forEach((statement) => handle.exec(statement)) });
  const manager = store.coordinators().find(({ id }) => values.manager === undefined || id === values.manager);
  if (manager === undefined) throw new Error(`${path} holds no manager ${values.manager ?? ""}`);
  const [elsewhere, feedIssue] = store.issues(manager.id).map(({ id }) => id);
  if (elsewhere === undefined || feedIssue === undefined) throw new Error(`${manager.id} has fewer than two issues`);
  const board = createBoard(LISTED_IDLE, store);
  const feeds = createFeedReader(LISTED_IDLE, store);
  const decisions = store.decisions(manager.id).length;
  console.log(`${store.issues(manager.id).length} issues, ${decisions} decisions`);

  await timed("Board read (read + output schema)", READS, async () => coordinatorContract.board.output.parse(await board.read(manager.id)));

  const feedRead = async () => coordinatorContract.issueFeed.output.parse(await feeds.feed(manager.id, feedIssue));
  const fewer = await timed(`Feed read of ${feedIssue}, ${decisions} decisions on the manager`, READS, feedRead);
  for (let i = 0; i < EXTRA_DECISIONS; i++) {
    store.insertDecision(manager.id, { question: `Extra question ${i}?`, context: CONTEXT, details: null, options: [{ label: "Queue", details: OPTION_DETAILS }, { label: "Inline", details: OPTION_DETAILS }], recommended: "Queue", issueId: elsewhere, askedBy: null }, [], Date.now());
  }
  const more = await timed(`Feed read of ${feedIssue}, ${decisions + EXTRA_DECISIONS} decisions on the manager`, READS, feedRead);
  console.log(`Feed read grew ${(more / fewer).toFixed(2)}x with ${EXTRA_DECISIONS} more decisions on another issue`);
}

const LISTED_IDLE = {
  sdk: {
    threads: {
      list: async ({ threadIds }: { threadIds: readonly string[] }) => threadIds.map((id) => ({ id, status: "idle" as const, hasPendingInteraction: false, environmentId: `env_${id}`, environmentBranchName: null, archivedAt: null, deletedAt: null })),
      events: { list: async (): Promise<{ seq: number }[]> => [] },
    },
  },
};

switch (mode) {
  case "seed":
    await seedInto(file);
    break;
  case "read":
    await readFrom(file);
    break;
  default:
    throw new Error(USAGE);
}
