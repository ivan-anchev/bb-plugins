// A characterization test of PR Reviews against GitHub: for every RPC method, the gh and git calls
// it makes, in order, the child environment the plugin sets for them, and what the method returns
// or refuses, recorded in github-golden.json. runHostCommand is replaced by a strict replayer of
// the replies the golden recorded; gh.ts, the argument builders and parsers, the handlers, reviews
// and the review reader run for real, over a real store and bb's own fake plugin host. Each call
// also runs the real runHostCommand over a stand-in for the SDK's execHostFile, which reports the
// launch it was asked for, so the transcript records what the child would get.
//
// UPDATE_GOLDEN=1 re-records the file from what the code does now: each call gets the reply
// recorded for its argv, or for a changed argv the reply recorded at its position. Review that diff.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { mock, test } from "node:test";
import { Writable } from "node:stream";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import * as sdkProcess from "@get-bb/plugin-sdk/process";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import Database from "better-sqlite3";
import { z } from "zod";
import type { ReviewThread } from "../comments/thread-schema.ts";
import { prReviewsContract } from "../contract.ts";
import { guideSchema } from "../guide/guide-schema.ts";
import { repoSchema } from "../github/repo.ts";
import { defineReviewSettings } from "./settings.ts";
import { openStore, type Store } from "./store.ts";

const GOLDEN_URL = new URL("github-golden.json", import.meta.url);
const fixtureUrl = (path: string) => new URL(`../github/fixtures/${path}`, import.meta.url);
const UPDATE = process.env.UPDATE_GOLDEN === "1";

// ---- the golden's shape ----

// What a recorded call answered: stdout given inline, stdout read from a fixture, or the failure a
// fixture recorded from a real gh run (fixtures/gh-failures).
const replySchema = z.union([
  z.strictObject({ stdout: z.string() }),
  z.strictObject({ fixture: z.string() }),
  z.strictObject({ failure: z.string() }),
]);
type Reply = z.infer<typeof replySchema>;

// `stdin`: what the call writes to the child, null for nothing.
const callSchema = z.strictObject({ command: z.enum(["gh", "git"]), args: z.array(z.string()), stdin: z.string().nullable(), reply: replySchema });
type Call = z.infer<typeof callSchema>;

const outcomeSchema = z.union([z.strictObject({ result: z.unknown() }), z.strictObject({ refusal: z.strictObject({ code: z.string(), message: z.string() }) })]);
type Outcome = z.infer<typeof outcomeSchema>;

// `env`: the names of the variables the plugin itself sets in its calls' child environment.
const caseSchema = z.strictObject({ case: z.string(), calls: z.array(callSchema), env: z.array(z.string()), outcome: outcomeSchema });
type GoldenCase = z.infer<typeof caseSchema>;

const goldenSchema = z.record(z.string(), z.array(caseSchema));
const goldenText = readFileSync(GOLDEN_URL, "utf8");
const golden = goldenSchema.parse(JSON.parse(goldenText));

// ---- no token, before anything is replayed or written ----

// GitHub's and GitLab's token prefixes, spelled with one-character classes so a grep for tokens in
// the source doesn't find this line. A match is reported by where it is, never by its text.
const TOKEN = /gh[pousr]_|github[_]pat_|glpat[-]|gloas[-]/;

const fixturesReplayed = [
  ...new Set(Object.values(golden).flatMap((cases) => cases.flatMap((entry) => entry.calls.flatMap(({ reply }) => ("stdout" in reply ? [] : ["fixture" in reply ? reply.fixture : reply.failure]))))),
];
const HOLDING_A_TOKEN = [
  ...(TOKEN.test(goldenText) ? ["github-golden.json"] : []),
  ...fixturesReplayed.filter((path) => TOKEN.test(readFileSync(fixtureUrl(path), "utf8"))).map((path) => `fixtures/${path}`),
];

// ---- replies, as the golden recorded them ----

type Argv = { command: Call["command"]; args: string[] };
const argvKey = ({ command, args }: Argv) => JSON.stringify([command, ...args]);

async function answer(reply: Reply): Promise<string> {
  if ("stdout" in reply) return reply.stdout;
  if ("fixture" in reply) return readFileSync(fixtureUrl(reply.fixture), "utf8");
  // As Node's execFile rejects: an Error carrying the child's code, output and timeout flag.
  throw Object.assign(new Error("Command failed"), JSON.parse(readFileSync(fixtureUrl(reply.failure), "utf8")));
}

// The reply the golden recorded for this exact argv.
function repliesByArgv(recorded: Call[]): Map<string, Reply> {
  const replies = new Map<string, Reply>();
  for (const call of recorded) {
    const known = replies.get(argvKey(call));
    assert.ok(known === undefined || JSON.stringify(known) === JSON.stringify(call.reply), `one argv, two replies: ${argvKey(call)}`);
    replies.set(argvKey(call), call.reply);
  }
  return replies;
}

// ---- the launch: what runHostCommand asks the SDK to start ----

// The environment the plugin's process inherits while a launch is made, fixed, so a variable the
// reader happens to export never reads as one the plugin sets.
const INHERITED = { HOME: "/Users/reader", PATH: "/usr/bin:/bin" };

const launchSchema = z.strictObject({ env: z.array(z.string()), stdin: z.string().nullable() });
type Launch = z.infer<typeof launchSchema>;

// The variables a launch's environment sets beyond what bb's toolchain gives the inherited one.
function variablesSetIn(env: NodeJS.ProcessEnv | undefined): string[] {
  if (env === undefined) return [];
  const inherited = sdkProcess.experimental_hostToolchain.environment({ ...INHERITED });
  return Object.keys(env)
    .filter((name) => env[name] !== inherited[name])
    .sort();
}

// Stands in for the SDK's execHostFile: starts nothing, and answers with the launch it was asked
// for, as JSON on stdout: the variables its environment sets and what was written to its stdin.
function reportLaunch(_command: string, _args?: readonly string[], options?: { env?: NodeJS.ProcessEnv }) {
  const written: string[] = [];
  const stdin = new Writable({ write: (chunk: Buffer, _encoding, done) => void (written.push(chunk.toString("utf8")), done()) });
  const launch = new Promise<{ stdout: string; stderr: string }>((resolve) =>
    setImmediate(() => resolve({ stdout: JSON.stringify({ env: variablesSetIn(options?.env), stdin: written.length === 0 ? null : written.join("") } satisfies Launch), stderr: "" })),
  );
  return Object.assign(launch, { child: { stdin } });
}

mock.module("@get-bb/plugin-sdk/process", { namedExports: { ...sdkProcess, experimental_execHostFile: reportLaunch } });
// The real runHostCommand, launching through reportLaunch.
const hostCommand = await import("../github/host-command.ts");

// The launch the real runHostCommand makes for this argv, with INHERITED as the process's
// environment while it starts the child. The rest of the test keeps its own: the runner reads it.
function launchOf(command: Argv["command"], args: string[]): Promise<string> {
  const own = process.env;
  process.env = { ...INHERITED };
  try {
    return hostCommand.runHostCommand(command, args);
  } finally {
    process.env = own;
  }
}

// ---- the replayer: the only stand-in below the RPC ----

// Answers each call with the reply the golden recorded for its argv; re-recording, a changed argv
// gets the reply recorded at its position. A call it has no reply for is kept, so the case fails
// naming it, and throws, so the code never reads an empty answer.
function replayerFor(recorded: Call[]) {
  const replies = repliesByArgv(recorded);
  const calls: Call[] = [];
  const env = new Set<string>();
  const unknown: string[] = [];

  const runHostCommand: typeof hostCommand.runHostCommand = async (command, args) => {
    const position = calls.length;
    const reply = replies.get(argvKey({ command, args })) ?? (UPDATE ? recorded[position]?.reply : undefined);
    if (reply === undefined) {
      unknown.push(argvKey({ command, args }));
      throw new Error(`The golden has no reply for ${argvKey({ command, args })}`);
    }
    // Kept in the order the calls start; the launch fills in its stdin.
    const call: Call = { command, args, stdin: null, reply };
    calls.push(call);
    const launch = launchSchema.parse(JSON.parse(await launchOf(command, args)));
    call.stdin = launch.stdin;
    for (const name of launch.env) env.add(name);
    return answer(reply);
  };
  return { runHostCommand, calls, env: () => [...env].sort(), unknown };
}

let replayer = replayerFor([]);
mock.module("../github/host-command.ts", {
  namedExports: { ...hostCommand, runHostCommand: (...argv: Parameters<typeof hostCommand.runHostCommand>) => replayer.runHostCommand(...argv) },
});
const { createRpcHandlers } = await import("./rpc-handlers.ts");
const { createReviewReader } = await import("./review-reader.ts");
const { createReviews } = await import("./reviews.ts");
const { snapshotPrDiff } = await import("../github/gh.ts");
const { fetchPrCommits } = await import("../github/pr-commits.ts");

// ---- the world every case runs in ----

// The inbox fixtures' search ran in August 2026; the sidebar counts a merge as recent from here.
const NOW = Date.parse("2026-08-22T00:00:00Z");
mock.timers.enable({ apis: ["Date"], now: NOW });

const LOCAL_HOST = "host_local";
const REPO = repoSchema.parse("ivan-anchev/bb-plugins");
const HEAD = "ff2bc97857da72054e99587086ddf022d0512df7";
const OLD_HEAD = "68ab1f02d28042d22a4ac0995e4b9890bcd2ff00";
const TARGET = { projectId: "proj_bb", number: 40 };
const CHECKOUT = { path: "/repos/bb-plugins", hostId: LOCAL_HOST, isDefault: true };

// One project per way a remote is read: bb's recorded remote, the checkout's origin (bb recorded
// none), and a remote off github.com.
const PROJECTS = [
  { id: "proj_bb", name: "bb-plugins", gitRemoteUrl: "https://github.com/ivan-anchev/bb-plugins.git", sources: [CHECKOUT] },
  { id: "proj_atlas", name: "atlas", gitRemoteUrl: null, sources: [{ path: "/repos/atlas", hostId: LOCAL_HOST, isDefault: true }] },
  { id: "proj_app", name: "app", gitRemoteUrl: "git@gitlab.example.com:team/app.git", sources: [] },
];

const DIFF = readFileSync(fixtureUrl("golden/pr-40.diff"), "utf8");
const LIBRARY = "plugins/generative-ui/src/library.ts";
const HUNK = "@@ -10,3 +10,3 @@";

const GUIDE = guideSchema.parse({
  overview: { problem: "Blocks had no actions.", approach: "Registers block actions in the library.", behaviour: null },
  steps: [{ title: "Register the actions", explanation: "The library now lists blockActions.", forYou: null, hunks: [{ file: LIBRARY, hunk: HUNK, collapsed: null }] }],
  hidden: [],
  findings: [{ file: LIBRARY, line: 11, side: "new", hunk: HUNK, priority: "p2", title: "Unversioned actions", body: "The version stays 1." }],
});

type ThreadList = BbPluginApi["sdk"]["threads"]["list"];
// A review thread as bb lists it, down to the fields the review reader reads.
type ThreadRow = Pick<Awaited<ReturnType<ThreadList>>[number], "id" | "status" | "updatedAt">;

/** A guide for `headSha` by `threadId`, with the run that asked for it. */
function guided(store: Store, headSha: string, threadId: string): void {
  const key = { repo: REPO, number: TARGET.number, headSha };
  store.saveRun({ key, threadId, requestedAt: NOW - 60_000 }, DIFF);
  store.saveGuide({ key, threadId, model: "claude-opus-5-5", submittedAt: NOW - 30_000, guide: GUIDE });
}

/** A run for the current head by `threadId`, with no guide yet. */
function running(store: Store, threadId: string): void {
  store.saveRun({ key: { repo: REPO, number: TARGET.number, headSha: HEAD }, threadId, requestedAt: NOW - 60_000 }, DIFF);
}

// ---- the cases ----

type Method = keyof typeof prReviewsContract;
type Input<M extends Method> = z.input<(typeof prReviewsContract)[M]["input"]>;
type Scenario = { method: Method; case: string; input: unknown; seed: (store: Store) => void; threads: ThreadRow[] };

const scenarioOf = <M extends Method>(method: M, name: string, input: Input<M>, world: Partial<Pick<Scenario, "seed" | "threads">> = {}): Scenario => ({
  method,
  case: name,
  input,
  seed: world.seed ?? (() => undefined),
  threads: world.threads ?? [],
});

const LINE_COMMENT = { kind: "line", commit: HEAD, path: LIBRARY, start: { side: "new", line: 10 }, end: { side: "new", line: 11 }, body: "@hubot why blockActions?" } as const;
const REVIEW_ID = "PRR_kwDOVq1kJs8AAAABXWhFPA";
const GITHUB_THREAD: ReviewThread = {
  id: "PRRT_kwDOVjmb-s61pTAP",
  path: LIBRARY,
  resolvedBy: null,
  outdated: false,
  subject: { kind: "file" },
  comments: [{ id: 2511447020, url: "https://github.com/ivan-anchev/bb-plugins/pull/40#discussion_r2511447020", author: { login: "octocat", bot: false }, body: "Is this exported?", createdAt: "2026-11-10T10:02:59Z", pending: false }],
};

const SCENARIOS: Scenario[] = [
  scenarioOf("inbox", "lists the PRs GitHub's search finds across the projects' repos, with their stacks", {}),
  scenarioOf("visits", "lists the PR pages the reader opened", {}, { seed: (store) => store.saveVisit({ projectId: "proj_bb", repo: REPO, number: 40, openedAt: NOW - 1_000 }) }),
  scenarioOf("recordVisit", "records the opening of a PR page", TARGET),
  scenarioOf("pullRequests", "lists the project's open PRs with their review state", { projectId: "proj_bb" }, {
    seed: (store) => guided(store, HEAD, "thr_guide"),
    threads: [{ id: "thr_guide", status: "idle", updatedAt: NOW - 30_000 }],
  }),
  scenarioOf("pullRequest", "reads the PR, its repo's merge methods and its review state", TARGET),
  scenarioOf("guide", "reads a stored guide and the diff it was written for", { ...TARGET, headSha: HEAD }, { seed: (store) => guided(store, HEAD, "thr_guide") }),
  scenarioOf("changes", "reads the PR's diff between two agreeing reads of its commits", TARGET),
  scenarioOf("fileContent", "reads one file at one commit", { projectId: "proj_bb", sha: HEAD, path: "docs/block library.md" }),
  scenarioOf("startReview", "fetches the PR's commits into the checkout, then spawns a review thread", TARGET),
  scenarioOf("cancelReview", "stops the running review thread", TARGET, {
    seed: (store) => running(store, "thr_running"),
    threads: [{ id: "thr_running", status: "active", updatedAt: NOW - 5_000 }],
  }),
  scenarioOf("nudgeReview", "nudges a review thread that settled without a guide", TARGET, {
    seed: (store) => running(store, "thr_settled"),
    threads: [{ id: "thr_settled", status: "idle", updatedAt: NOW - 5_000 }],
  }),
  scenarioOf("updateGuide", "asks the stale guide's open thread to update it for the new head", TARGET, {
    seed: (store) => guided(store, OLD_HEAD, "thr_stale"),
    threads: [{ id: "thr_stale", status: "idle", updatedAt: NOW - 30_000 }],
  }),
  scenarioOf("askAboutFinding", "sends a question about a finding to the guide's thread", { ...TARGET, headSha: HEAD, findingIndex: 0, question: "Should the version change?" }, {
    seed: (store) => guided(store, HEAD, "thr_guide"),
  }),
  scenarioOf("askAboutLines", "sends a question about selected lines to the PR's review thread", { ...TARGET, quote: { path: LIBRARY, commit: HEAD, start: { side: "new", line: 11 }, end: { side: "new", line: 11 }, lines: ["  actions: blockActions,"] }, question: "Where is this defined?" }, {
    seed: (store) => guided(store, HEAD, "thr_guide"),
    threads: [{ id: "thr_guide", status: "idle", updatedAt: NOW - 30_000 }],
  }),
  scenarioOf("askAboutGitHubThread", "sends a question about a GitHub review thread to the PR's review thread", { ...TARGET, thread: GITHUB_THREAD, question: "Is it?" }, {
    seed: (store) => guided(store, HEAD, "thr_guide"),
    threads: [{ id: "thr_guide", status: "idle", updatedAt: NOW - 30_000 }],
  }),
  scenarioOf("comments", "reads the review threads, timeline, changed paths and the reader's pending review", TARGET),
  scenarioOf("postComment", "posts a line-range comment", { ...TARGET, request: LINE_COMMENT }),
  scenarioOf("postComment", "refuses with GitHub's 422 while the reader has a pending review", { ...TARGET, request: LINE_COMMENT }),
  scenarioOf("replyToThread", "posts a reply in a review thread", { ...TARGET, commentId: 2511447020, body: "> Is this exported?\n\nYes." }),
  scenarioOf("replyToThread", "refuses with GitHub's 404", { ...TARGET, commentId: 2511447020, body: "Yes." }),
  scenarioOf("postConversationComment", "posts a comment on the conversation", { ...TARGET, body: "Thanks!" }),
  scenarioOf("postConversationComment", "refuses a timed-out post, which may have posted", { ...TARGET, body: "Thanks!" }),
  scenarioOf("changePrState", "closes the PR", { ...TARGET, change: "close" }),
  scenarioOf("changePrState", "refuses to close a PR that was merged", { ...TARGET, change: "close" }),
  scenarioOf("mergePr", "squash-merges the PR at the head the page shows", { ...TARGET, method: "squash", headSha: HEAD }),
  scenarioOf("mergePr", "refuses once a push moved the head", { ...TARGET, method: "squash", headSha: OLD_HEAD }),
  scenarioOf("addToReview", "adds a line comment to a pending review GitHub starts", { ...TARGET, request: LINE_COMMENT, reviewId: null }),
  scenarioOf("addToReview", "refuses a timed-out add, which may have added the comment", { ...TARGET, request: LINE_COMMENT, reviewId: REVIEW_ID }),
  scenarioOf("addReplyToReview", "adds a reply to the pending review", { ...TARGET, threadId: GITHUB_THREAD.id, reviewId: REVIEW_ID, body: "Yes." }),
  scenarioOf("addReplyToReview", "refuses a timed-out add, which may have added the reply", { ...TARGET, threadId: GITHUB_THREAD.id, reviewId: REVIEW_ID, body: "Still yes." }),
  scenarioOf("submitReview", "submits the pending review as a request for changes", { ...TARGET, reviewId: REVIEW_ID, event: "REQUEST_CHANGES", body: "See the comments." }),
  scenarioOf("submitReview", "approves with no pending review", { ...TARGET, reviewId: null, event: "APPROVE", body: "" }),
  scenarioOf("submitReview", "refuses a timed-out submit, which may have submitted", { ...TARGET, reviewId: REVIEW_ID, event: "COMMENT", body: "Looks fine." }),
  scenarioOf("discardReview", "discards the pending review", { ...TARGET, reviewId: REVIEW_ID }),
  scenarioOf("discardReview", "refuses a timed-out discard, which may have discarded", { ...TARGET, reviewId: "PRR_kwDOVq1kJs8AAAABXWhHRC" }),
];

// ---- running a case ----

// The bb calls the plugin makes, typed against the parts of bb each consumer declares.
type HandlersBb = Parameters<typeof createRpcHandlers>[0]["bb"];
type ReviewsBb = Parameters<typeof createReviews>[0]["bb"];

function bbStubs(threads: ThreadRow[]) {
  const listProjects: HandlersBb["sdk"]["projects"]["list"] = async () => PROJECTS;
  const getProject: ReviewsBb["sdk"]["projects"]["get"] = async () => ({ sources: [CHECKOUT] });
  const config: ReviewsBb["sdk"]["system"]["config"] = async () => ({ primaryHostId: LOCAL_HOST });
  const listThreads = async (args: Parameters<ThreadList>[0]): Promise<ThreadRow[]> => threads.filter((thread) => args?.threadIds?.includes(thread.id));
  const spawn: ReviewsBb["sdk"]["threads"]["spawn"] = async () => ({ id: "thr_review" });
  const send: ReviewsBb["sdk"]["threads"]["send"] = async () => ({ delivery: "sent", ok: true });
  const stop: ReviewsBb["sdk"]["threads"]["stop"] = async () => ({ ok: true });
  return { projects: { list: listProjects, get: getProject }, system: { config }, threads: { list: listThreads, spawn, send, stop } };
}

// The plugin as server.ts composes it, on bb's fake host with a real store in memory. Every bb
// call the code makes and the fake doesn't stub here throws.
function pluginIn({ seed, threads }: Scenario) {
  const { bb, harness } = createFakePluginHost({ sdk: bbStubs(threads) });
  const db = new Database(":memory:");
  const store = openStore({ database: () => db, migrate: (handle, statements) => statements.forEach((statement) => handle.exec(statement)) });
  seed(store);
  const reader = createReviewReader({ bb, store });
  const reviews = createReviews({ bb, store, settings: defineReviewSettings(bb), reader, github: { snapshotPrDiff, fetchPrCommits } });
  bb.rpc.register(prReviewsContract, createRpcHandlers({ bb, store, reader, reviews }));
  return harness;
}

// The codes the plugin refuses with on purpose. Any other (handler_error, invalid_output…) is a
// failure of the code under test, never a refusal to record.
const REFUSAL_CODES = ["forbidden", "not_found", "conflict", "invalid"];

// A refusal reaches the app as an Error with the refusal's code.
const refusalOf = (error: unknown) => {
  const { code, message } = z.object({ code: z.string(), message: z.string() }).parse(error);
  return { code, message };
};

async function record(scenario: Scenario, recorded: Call[]): Promise<GoldenCase> {
  replayer = replayerFor(recorded);
  const harness = pluginIn(scenario);
  let outcome: Outcome;
  try {
    outcome = { result: await harness.behavior.callRpc(scenario.method, scenario.input) };
  } catch (error) {
    outcome = { refusal: refusalOf(error) };
  } finally {
    // Ends the sidebar's catch-up after a state change before it reads GitHub again.
    await harness.lifecycle.dispose();
  }
  assert.deepEqual(replayer.unknown, [], "gh or git was called with an argv the golden has no reply for");
  if ("refusal" in outcome) {
    const { code, message } = outcome.refusal;
    assert.ok(REFUSAL_CODES.includes(code), `${scenario.method} failed with ${code}, not a refusal: ${message}`);
  }
  const recordedCase = { case: scenario.case, calls: replayer.calls, env: replayer.env(), outcome };
  assert.ok(!TOKEN.test(JSON.stringify(recordedCase)), `the recorded case "${scenario.case}" of ${scenario.method} holds a token`);
  return recordedCase;
}

const rerecorded: Record<string, GoldenCase[]> = {};

for (const scenario of SCENARIOS) {
  test(`${scenario.method}: ${scenario.case}`, async () => {
    assert.deepEqual(HOLDING_A_TOKEN, [], "these files hold a token, so nothing is replayed");
    const expected = golden[scenario.method]?.find((entry) => entry.case === scenario.case);
    if (UPDATE) {
      (rerecorded[scenario.method] ??= []).push(await record(scenario, expected?.calls ?? []));
      return;
    }
    assert.ok(expected !== undefined, `the golden has no case "${scenario.case}" for ${scenario.method}: run with UPDATE_GOLDEN=1`);
    assert.deepEqual(await record(scenario, expected.calls), expected);
  });
}

// Runs after every case: top-level tests run in order. Only a whole re-recording is written.
test("UPDATE_GOLDEN=1 writes the re-recorded golden", { skip: !UPDATE }, () => {
  assert.equal(Object.values(rerecorded).flat().length, SCENARIOS.length, "a case failed, so the golden stays as it was");
  const text = `${JSON.stringify(rerecorded, null, 2)}\n`;
  assert.ok(!TOKEN.test(text), "the re-recorded golden holds a token, so it isn't written");
  writeFileSync(GOLDEN_URL, text);
});

test("the golden records every method of the contract, and only those", { skip: UPDATE }, () => {
  assert.deepEqual(Object.keys(golden).sort(), Object.keys(prReviewsContract).sort());
});

test("the golden and the fixtures it replays hold no token", () => {
  assert.deepEqual(HOLDING_A_TOKEN, []);
});
