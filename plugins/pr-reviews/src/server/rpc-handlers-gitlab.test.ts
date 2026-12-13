import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { repoSchema } from "../forge/repo.ts";

// The real RPC handlers over a GitLab project, with every process they start recorded where the
// runner hands it to bb. glab has never been asked about the host (a cold cache): its sign-in is
// checked only when a project is resolved, so a refusal before that runs no process at all.
const processes: string[][] = [];
mock.module("@get-bb/plugin-sdk/process", {
  namedExports: {
    experimental_hostToolchain: { environment: (env: Record<string, string | undefined>) => ({ ...env }) },
    experimental_execHostFile: (command: string, args: string[]) => {
      processes.push([command, ...args]);
      const answer = JSON.stringify(args[0] === "auth" ? { hosts: [{ host: "gitlab.com", state: "success" }] } : { id: 103 });
      // A write asks for the response's status line and headers ahead of its body (--include).
      const stdout = args.includes("--include") ? `HTTP/1.1 201 Created\nContent-Type: application/json\r\n\r\n${answer}` : answer;
      const stdin = { on: () => stdin, end: () => {} };
      return Object.assign(Promise.resolve({ stdout, stderr: "" }), { child: { stdin } });
    },
  },
});
const { createRpcHandlers } = await import("./rpc-handlers.ts");

const SANDBOX = "git@gitlab.com:test-group1121950/bb-pr-reviews-sandbox.git";
let remote = SANDBOX;
const notCalled = async () => assert.fail("not part of these tests");
const handlers = createRpcHandlers({
  bb: {
    sdk: { projects: { list: async () => [{ id: "proj_lab", name: "sandbox", gitRemoteUrl: remote, sources: [] }] } },
    rpc: { experimental_invalidate: () => {} },
    onDispose: () => {},
  },
  store: { guide: () => assert.fail("unused"), snapshotFiles: () => assert.fail("unused"), saveVisit: () => assert.fail("unused"), visits: () => assert.fail("unused") },
  reader: { withReviews: notCalled, pullRequest: notCalled, runningReview: notCalled, threadIsOpen: notCalled },
  reviews: { start: notCalled, update: notCalled, cancel: notCalled, nudge: notCalled, ask: notCalled, askAboutLines: notCalled, askAboutGitHubThread: notCalled },
});

const FROM_APP = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal } as const;
const call = async <Input, Output>(handler: (input: Input, context: typeof FROM_APP) => Output | Promise<Output>, input: Input) => handler(input, FROM_APP);

const TARGET = { projectId: "proj_lab", number: 2, repo: repoSchema.parse("gitlab:gitlab.com/test-group1121950/bb-pr-reviews-sandbox") };
const HEAD = "da16e76dc85675c50c9e12fd2ae4e08d59e85fa0";
const BODY = "Looks good.\n/approve";
const line = { kind: "line", commit: HEAD, path: "cart.js", start: null, end: { side: "new", line: 7 }, body: BODY } as const;

// The six RPCs that send text, each given a body GitLab would run as a quick action.
const textRpcs: [string, () => Promise<unknown>][] = [
  ["postComment", () => call(handlers.postComment, { ...TARGET, request: line })],
  ["replyToThread", () => call(handlers.replyToThread, { ...TARGET, threadId: "6a9c1a", commentId: 101, body: BODY })],
  ["postConversationComment", () => call(handlers.postConversationComment, { ...TARGET, body: BODY })],
  ["addToReview", () => call(handlers.addToReview, { ...TARGET, request: line, reviewId: null })],
  ["addReplyToReview", () => call(handlers.addReplyToReview, { ...TARGET, threadId: "6a9c1a", reviewId: "drafts:301", body: BODY })],
  ["submitReview", () => call(handlers.submitReview, { ...TARGET, reviewId: "drafts:301", event: "COMMENT", body: BODY, headSha: HEAD })],
];

for (const [rpc, send] of textRpcs) {
  test(`${rpc} refuses a quick action for a GitLab project before any process runs, glab's sign-in included`, async () => {
    processes.length = 0;
    await assert.rejects(send(), (error) => error instanceof Refusal && error.message === "GitLab would run `/approve` as a quick action. Put it in backticks to post it as text.");
    assert.deepEqual(processes, []);
  });
}

test("a write whose project now resolves to another repo than the page showed is refused before it is sent", async () => {
  processes.length = 0;
  remote = "git@gitlab.com:test-group1121950/another-project.git";
  try {
    await assert.rejects(call(handlers.postConversationComment, { ...TARGET, body: "Thanks" }), (error) => error instanceof Refusal && /remote has changed since the page loaded/.test(error.message));
    await assert.rejects(call(handlers.changePrState, { ...TARGET, change: "close" }), /remote has changed/);
    await assert.rejects(call(handlers.discardReview, { ...TARGET, reviewId: "drafts:301" }), /remote has changed/);
  } finally {
    remote = SANDBOX;
  }
  assert.deepEqual(processes.map((args) => args.slice(0, 3)), [["glab", "auth", "status"]], "only glab's sign-in was asked, once");
});

test("a write for the repo the page showed goes to it", async () => {
  processes.length = 0;
  const posted = await call(handlers.postConversationComment, { ...TARGET, body: "Thanks" });
  assert.deepEqual(posted, { url: "https://gitlab.com/test-group1121950/bb-pr-reviews-sandbox/-/merge_requests/2#note_103" });
  assert.deepEqual(processes.at(-1)?.slice(0, 8), ["glab", "api", "--hostname", "gitlab.com", "--include", "--method", "POST", "projects/test-group1121950%2Fbb-pr-reviews-sandbox/merge_requests/2/notes"]);
});
