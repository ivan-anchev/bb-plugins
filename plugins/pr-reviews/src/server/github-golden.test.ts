// A characterization test of PR Reviews against GitHub: for every RPC method, the gh and git calls
// it makes, in order, and what it returns or refuses, recorded in github-golden.json. Only
// runHostCommand is replaced, by a strict replayer of the replies the golden recorded; gh.ts, the
// argument builders and parsers, the handlers, reviews and the review reader run for real, over a
// real store and bb's own fake plugin host.
//
// UPDATE_GOLDEN=1 re-records the file: each call gets the reply recorded at its position, and the
// calls, environment and outcomes are rewritten from what the code does now. Review that diff.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, mock, test } from "node:test";
import { experimental_hostToolchain as hostToolchain } from "@get-bb/plugin-sdk/process";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import Database from "better-sqlite3";
import { z } from "zod";
import type { ReviewThread } from "../comments/thread-schema.ts";
import { prReviewsContract } from "../contract.ts";
import { guideSchema } from "../guide/guide-schema.ts";
import * as hostCommand from "../github/host-command.ts";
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

// stdin is null: runHostCommand passes the child no input today.
const callSchema = z.strictObject({ command: z.enum(["gh", "git"]), args: z.array(z.string()), stdin: z.null(), reply: replySchema });
type Call = z.infer<typeof callSchema>;

const outcomeSchema = z.union([z.strictObject({ result: z.unknown() }), z.strictObject({ refusal: z.strictObject({ code: z.string(), message: z.string() }) })]);
type Outcome = z.infer<typeof outcomeSchema>;

// `env`: the names of the variables the plugin itself sets in the child's environment.
const caseSchema = z.strictObject({ case: z.string(), calls: z.array(callSchema), env: z.array(z.string()), outcome: outcomeSchema });
type GoldenCase = z.infer<typeof caseSchema>;

const goldenSchema = z.record(z.string(), z.array(caseSchema));
const golden = goldenSchema.parse(JSON.parse(readFileSync(GOLDEN_URL, "utf8")));

// ---- the replayer: the only stand-in below the RPC ----

type Argv = { command: Call["command"]; args: string[] };
const argvKey = ({ command, args }: Argv) => JSON.stringify([command, ...args]);

async function answer(reply: Reply): Promise<string> {
  if ("stdout" in reply) return reply.stdout;
  if ("fixture" in reply) return readFileSync(fixtureUrl(reply.fixture), "utf8");
  // As Node's execFile rejects: an Error carrying the child's code, output and timeout flag.
  throw Object.assign(new Error("Command failed"), JSON.parse(readFileSync(fixtureUrl(reply.failure), "utf8")));
}

type ReplyOf = (argv: Argv, position: number) => Reply | undefined;

// The reply the golden recorded for this exact argv.
function byArgv(recorded: Call[]): ReplyOf {
  const replies = new Map<string, Reply>();
  for (const call of recorded) {
    const known = replies.get(argvKey(call));
    assert.ok(known === undefined || JSON.stringify(known) === JSON.stringify(call.reply), `one argv, two replies: ${argvKey(call)}`);
    replies.set(argvKey(call), call.reply);
  }
  return (argv) => replies.get(argvKey(argv));
}

// The reply the golden recorded at this position: re-recording, so a changed argument can be recorded.
const byPosition = (recorded: Call[]): ReplyOf => (_argv, position) => recorded[position]?.reply;

// Answers each call with the reply the golden recorded for it. A call it has no reply for is kept,
// so the case fails naming it, and throws, so the code never reads an empty answer.
function replayerFor(recorded: Call[]) {
  const replyOf = UPDATE ? byPosition(recorded) : byArgv(recorded);
  const calls: Call[] = [];
  const unknown: string[] = [];

  const runHostCommand: typeof hostCommand.runHostCommand = async (command, args) => {
    const reply = replyOf({ command, args }, calls.length);
    if (reply === undefined) {
      unknown.push(argvKey({ command, args }));
      throw new Error(`The golden has no reply for ${argvKey({ command, args })}`);
    }
    calls.push({ command, args, stdin: null, reply });
    return answer(reply);
  };
  return { runHostCommand, calls, unknown };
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

// The variables hostCommandEnvironment sets itself: what it adds to an empty environment beyond
// what bb's toolchain adds (PATH, proxies). Read with nothing inherited, so the caller's own
// variables never count.
function variablesThePluginSets(): string[] {
  const inherited = process.env;
  process.env = {};
  try {
    const toolchain = hostToolchain.environment({});
    const ours = hostCommand.hostCommandEnvironment();
    return Object.keys(ours)
      .filter((name) => ours[name] !== toolchain[name])
      .sort();
  } finally {
    process.env = inherited;
  }
}
const PLUGIN_ENV = variablesThePluginSets();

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

// A review thread as bb lists it: what the reader derives review state from.
type ThreadRow = { id: string; status: "active" | "idle"; updatedAt: number };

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
  scenarioOf("mergePr", "squash-merges the PR at the head the page shows", { ...TARGET, method: "squash", headSha: HEAD }),
  scenarioOf("mergePr", "refuses once a push moved the head", { ...TARGET, method: "squash", headSha: OLD_HEAD }),
  scenarioOf("addToReview", "adds a line comment to a pending review GitHub starts", { ...TARGET, request: LINE_COMMENT, reviewId: null }),
  scenarioOf("addReplyToReview", "adds a reply to the pending review", { ...TARGET, threadId: GITHUB_THREAD.id, reviewId: REVIEW_ID, body: "Yes." }),
  scenarioOf("submitReview", "submits the pending review as a request for changes", { ...TARGET, reviewId: REVIEW_ID, event: "REQUEST_CHANGES", body: "See the comments." }),
  scenarioOf("submitReview", "approves with no pending review", { ...TARGET, reviewId: null, event: "APPROVE", body: "" }),
  scenarioOf("submitReview", "refuses a timed-out submit, which may have submitted", { ...TARGET, reviewId: REVIEW_ID, event: "COMMENT", body: "Looks fine." }),
  scenarioOf("discardReview", "discards the pending review", { ...TARGET, reviewId: REVIEW_ID }),
];

// ---- running a case ----

// The plugin as server.ts composes it, on bb's fake host with a real store in memory. Every bb
// call the code makes and the fake doesn't stub here throws.
function pluginIn({ seed, threads }: Scenario) {
  const { bb, harness } = createFakePluginHost({
    sdk: {
      projects: { list: async () => PROJECTS, get: async () => ({ sources: [CHECKOUT] }) },
      system: { config: async () => ({ primaryHostId: LOCAL_HOST }) },
      threads: {
        list: async (args) => threads.filter((thread) => args?.threadIds?.includes(thread.id)),
        spawn: async () => ({ id: "thr_review" }),
        send: async () => ({}),
        stop: async () => ({ ok: true }),
      },
    },
  });
  const db = new Database(":memory:");
  const store = openStore({ database: () => db, migrate: (handle, statements) => statements.forEach((statement) => handle.exec(statement)) });
  seed(store);
  const reader = createReviewReader({ bb, store });
  const reviews = createReviews({ bb, store, settings: defineReviewSettings(bb), reader, github: { snapshotPrDiff, fetchPrCommits } });
  bb.rpc.register(prReviewsContract, createRpcHandlers({ bb, store, reader, reviews }));
  return harness;
}

// A refusal reaches the app as an Error with the refusal's code.
const refusalOf = (error: unknown) => z.object({ code: z.string(), message: z.string() }).parse(error);

async function record(scenario: Scenario, recorded: Call[]): Promise<GoldenCase> {
  replayer = replayerFor(recorded);
  const harness = pluginIn(scenario);
  let outcome: Outcome;
  try {
    outcome = { result: await harness.behavior.callRpc(scenario.method, scenario.input) };
  } catch (error) {
    const { code, message } = refusalOf(error);
    outcome = { refusal: { code, message } };
  } finally {
    // Ends the sidebar's catch-up after a state change before it reads GitHub again.
    await harness.lifecycle.dispose();
  }
  assert.deepEqual(replayer.unknown, [], "gh or git was called with an argv the golden has no reply for");
  return { case: scenario.case, calls: replayer.calls, env: replayer.calls.length === 0 ? [] : PLUGIN_ENV, outcome };
}

const rerecorded: Record<string, GoldenCase[]> = {};

for (const scenario of SCENARIOS) {
  test(`${scenario.method}: ${scenario.case}`, async () => {
    const expected = golden[scenario.method]?.find((entry) => entry.case === scenario.case);
    if (UPDATE) {
      (rerecorded[scenario.method] ??= []).push(await record(scenario, expected?.calls ?? []));
      return;
    }
    assert.ok(expected !== undefined, `the golden has no case "${scenario.case}" for ${scenario.method}: run with UPDATE_GOLDEN=1`);
    assert.deepEqual(await record(scenario, expected.calls), expected);
  });
}

// Only a whole re-recording is written: a case that failed keeps the file as it was.
after(() => {
  if (UPDATE && Object.values(rerecorded).flat().length === SCENARIOS.length) writeFileSync(GOLDEN_URL, `${JSON.stringify(rerecorded, null, 2)}\n`);
});

test("the golden records every method of the contract, and only those", { skip: UPDATE }, () => {
  assert.deepEqual(Object.keys(golden).sort(), Object.keys(prReviewsContract).sort());
});

test("the golden and the fixtures it replays hold no token", () => {
  const replayed = Object.values(golden).flatMap((cases) => cases.flatMap((entry) => entry.calls.flatMap(({ reply }) => ("stdout" in reply ? [] : ["fixture" in reply ? reply.fixture : reply.failure]))));
  // GitHub's and GitLab's token prefixes, spelled with one-character classes so a grep for tokens
  // in the source doesn't find this line.
  const TOKEN = /gh[pousr]_|github[_]pat_|glpat[-]|gloas[-]/;
  for (const url of [GOLDEN_URL, ...[...new Set(replayed)].map(fixtureUrl)]) {
    assert.doesNotMatch(readFileSync(url, "utf8"), TOKEN, url.pathname);
  }
});
