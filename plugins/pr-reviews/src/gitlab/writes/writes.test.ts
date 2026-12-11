import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { CommentRequest, LineRef } from "../../comments/comment-schema.ts";
import { repoSchema } from "../../forge/repo.ts";

// Every write the GitLab adapter makes, through a fake glab that records each run's argv and what it
// read on stdin, and answers as gitlab.com does. The merge request is the sandbox's !2 as gitlab.com
// served it: cart.js changed (a removed line, added lines, context) and notes.md renamed to
// journal.md, unchanged.
type Run = { args: string[]; stdin: string | null };
const runs: Run[] = [];
let answer: (run: Run) => string | Error = () => assert.fail("no answer set");
mock.module("@get-bb/plugin-sdk/process", {
  namedExports: {
    experimental_hostToolchain: { environment: (env: Record<string, string | undefined>) => ({ ...env }) },
    experimental_execHostFile: (command: string, args: string[]) => {
      assert.equal(command, "glab");
      const run: Run = { args, stdin: null };
      runs.push(run);
      const stdin = { on: () => stdin, end: (input: string) => void (run.stdin = input) };
      // why a microtask: the runner writes stdin after the call returns, and the answer reads it.
      const settled = Promise.resolve().then(() => {
        const stdout = answer(run);
        if (stdout instanceof Error) throw stdout;
        return { stdout, stderr: "" };
      });
      return Object.assign(settled, { child: { stdin } });
    },
  },
});
const { forgeFor } = await import("../../forge/forge.ts");

const REPO = repoSchema.parse("gitlab:gitlab.com/test-group1121950/bb-pr-reviews-sandbox");
const gitlab = forgeFor(REPO);
const P = "projects/test-group1121950%2Fbb-pr-reviews-sandbox/merge_requests/2";
const WEB_URL = "https://gitlab.com/test-group1121950/bb-pr-reviews-sandbox/-/merge_requests/2";
const BASE = "1775349936b77c6cb83a99d22e42c9c3e9efc4f9";
const HEAD = "da16e76dc85675c50c9e12fd2ae4e08d59e85fa0";
const SHAS = { base_sha: BASE, start_sha: BASE, head_sha: HEAD };
const RAW_DIFF = readFileSync(new URL("./fixtures/raw-diff-2.patch", import.meta.url), "utf8");
// sha1("cart.js"), which every line code on the file starts with.
const CART = "5fb51018983e64cdb56d75f0887a09654024e710";

/** What gitlab.com answers each request with; `head` is the merge request's head now. */
function gitlabAnswers(head = HEAD) {
  return ({ args }: Run): string | Error => {
    const [method, endpoint] = args.includes("--method") ? [args[args.indexOf("--method") + 1], args[args.indexOf("--method") + 2]] : ["GET", args.at(-1)!];
    const route = `${method} ${endpoint.replace(P, "P")}`;
    switch (route) {
      case "GET P":
        return JSON.stringify({ diff_refs: { base_sha: BASE, start_sha: BASE, head_sha: head } });
      case "GET P/raw_diffs":
        return RAW_DIFF;
      case "POST P/discussions":
        return JSON.stringify({ id: "6a9c1a", notes: [{ id: 101 }] });
      case "POST P/discussions/6a9c1a/notes":
        return JSON.stringify({ id: 102 });
      case "POST P/notes":
        return JSON.stringify({ id: 103 });
      case "POST P/draft_notes":
        return JSON.stringify({ id: 201 });
      case "POST P/draft_notes/bulk_publish":
        return "";
      case "POST P/approve":
        return JSON.stringify({ id: 9, approved: true });
      case "GET P/draft_notes?per_page=100&page=1":
        return JSON.stringify([{ id: 301 }, { id: 302 }]);
      case "DELETE P/draft_notes/301":
      case "DELETE P/draft_notes/302":
        return "";
      case "PUT P":
        return JSON.stringify({ iid: 2 });
      case "POST graphql":
        return JSON.stringify({ data: { mergeRequestSetDraft: { errors: [] } } });
      default:
        return assert.fail(`unexpected ${route}`);
    }
  };
}

function answerWith(answers: (run: Run) => string | Error) {
  runs.length = 0;
  answer = answers;
}

// Each run as the request it made: a read's endpoint, or a write's method, endpoint and JSON body.
const requests = () => runs.map(({ args, stdin }) => ({ args: args.slice(3), body: stdin === null ? null : JSON.parse(stdin) }));
const read = (endpoint: string) => ({ args: [endpoint], body: null });
const write = (method: string, endpoint: string, body: object | null = null) => ({ args: ["--method", method, endpoint, ...(body === null ? [] : ["--input", "-"])], body });
// The pinned diff every note on the diff is placed on: the head, the diff, the head again.
const PINNED = [read(P), read(`${P}/raw_diffs`), read(P)];

const line = (side: LineRef["side"], number: number): LineRef => ({ side, line: number });
const lineComment = (start: LineRef | null, end: LineRef, path = "cart.js"): CommentRequest => ({ kind: "line", commit: HEAD, path, start, end, body: "Why?" });

test("every run names its host, and every request is to an encoded endpoint under it", async () => {
  answerWith(gitlabAnswers());
  await gitlab.postConversationComment(REPO, 2, "Thanks");
  assert.deepEqual(runs[0].args.slice(0, 3), ["api", "--hostname", "gitlab.com"]);
});

// The table of decision 1: each line's numbers and line code as GitLab's own diff parser gives them.
const positions: [string, CommentRequest, object][] = [
  ["an added line sends new_line", lineComment(null, line("new", 7)), { ...SHAS, old_path: "cart.js", new_path: "cart.js", position_type: "text", new_line: 7 }],
  ["a removed line sends old_line", lineComment(null, line("old", 3)), { ...SHAS, old_path: "cart.js", new_path: "cart.js", position_type: "text", old_line: 3 }],
  ["a context line sends both", lineComment(null, line("new", 2)), { ...SHAS, old_path: "cart.js", new_path: "cart.js", position_type: "text", old_line: 2, new_line: 2 }],
  [
    "a range sends its last line, and line_range with each end's type and line code",
    lineComment(line("new", 4), line("new", 7)),
    {
      ...SHAS,
      old_path: "cart.js",
      new_path: "cart.js",
      position_type: "text",
      new_line: 7,
      line_range: { start: { line_code: `${CART}_4_4`, type: "old", old_line: 4, new_line: 4 }, end: { line_code: `${CART}_6_7`, type: "new", new_line: 7 } },
    },
  ],
  ["a file comment sends position_type file", { kind: "file", commit: HEAD, path: "cart.js", body: "Why?" }, { ...SHAS, old_path: "cart.js", new_path: "cart.js", position_type: "file" }],
  ["a renamed file sends its old path and its new one", { kind: "file", commit: HEAD, path: "journal.md", body: "Why?" }, { ...SHAS, old_path: "notes.md", new_path: "journal.md", position_type: "file" }],
];

for (const [name, request, position] of positions) {
  test(`postComment: ${name}, on the pinned diff, as POST P/discussions`, async () => {
    answerWith(gitlabAnswers());
    const posted = await gitlab.postComment(REPO, 2, request);
    assert.deepEqual(requests(), [...PINNED, write("POST", `${P}/discussions`, { body: "Why?", position })]);
    assert.deepEqual(posted, { url: `${WEB_URL}#note_101` });
  });

  test(`addReviewComment: ${name}, as a draft, POST P/draft_notes`, async () => {
    answerWith(gitlabAnswers());
    await gitlab.addReviewComment(REPO, 2, request, "drafts");
    assert.deepEqual(requests(), [...PINNED, write("POST", `${P}/draft_notes`, { note: "Why?", position })]);
  });
}

test("a range's line codes are the ones GitLab recorded for the same lines of !5's diff", async () => {
  const { positionOf } = await import("./note-position.ts");
  const { parsePrDiff } = await import("../../diff/parse-pr-diff.ts");
  const files = parsePrDiff(readFileSync(new URL("../discussions/fixtures/raw-diff.patch", import.meta.url), "utf8"));
  const refs = { baseSha: BASE, startSha: BASE, headSha: "9b2dc55180b467f564eb29b086b9afc39821818d" };
  const position = positionOf({ ...lineComment(line("new", 7), line("new", 9)), commit: refs.headSha }, files, refs);
  // From discussions.json: GitLab's own position of the range comment on the isEmpty function.
  assert.deepEqual("line_range" in position && position.line_range, {
    start: { line_code: `${CART}_6_7`, type: "new", new_line: 7 },
    end: { line_code: `${CART}_6_9`, type: "new", new_line: 9 },
  });
});

test("a line the merge request's diff doesn't hold, or a file it doesn't change, is refused, never posted elsewhere", async () => {
  for (const request of [lineComment(null, line("new", 40)), lineComment(null, line("old", 9)), lineComment(null, line("new", 1), "README.md")]) {
    answerWith(gitlabAnswers());
    await assert.rejects(gitlab.postComment(REPO, 2, request), (error) => error instanceof Refusal && /Refresh, then/.test(error.message));
    assert.deepEqual(requests(), PINNED, "only the reads ran");
  }
});

test("a comment or a draft on a head that has moved is refused, with no write", async () => {
  const moved = "e".repeat(40);
  for (const send of [() => gitlab.postComment(REPO, 2, lineComment(null, line("new", 7))), () => gitlab.addReviewComment(REPO, 2, lineComment(null, line("new", 7)), null)]) {
    answerWith(gitlabAnswers(moved));
    await assert.rejects(send(), (error) => error instanceof Refusal && error.message === "The merge request has new commits. Refresh, then comment.");
    assert.deepEqual(requests(), PINNED);
  }
});

test("a reply posts in its discussion, a conversation comment on the merge request, each to its note's page", async () => {
  answerWith(gitlabAnswers());
  const reply = await gitlab.postReply(REPO, 2, { threadId: "6a9c1a", commentId: 101, body: "Because." });
  const comment = await gitlab.postConversationComment(REPO, 2, "Thanks");
  assert.deepEqual(requests(), [write("POST", `${P}/discussions/6a9c1a/notes`, { body: "Because." }), write("POST", `${P}/notes`, { body: "Thanks" })]);
  assert.deepEqual([reply, comment], [{ url: `${WEB_URL}#note_102` }, { url: `${WEB_URL}#note_103` }]);
});

test("a drafted reply joins its discussion: POST P/draft_notes with in_reply_to_discussion_id", async () => {
  answerWith(gitlabAnswers());
  await gitlab.addReviewReply(REPO, 2, "6a9c1a", "drafts", "And this?");
  assert.deepEqual(requests(), [write("POST", `${P}/draft_notes`, { note: "And this?", in_reply_to_discussion_id: "6a9c1a" })]);
});

test("a comment and a request for changes are one bulk_publish, with the summary when there is one", async () => {
  answerWith(gitlabAnswers());
  await gitlab.submitReview(REPO, 2, { reviewId: "drafts", event: "COMMENT", body: "Looks fine.", headSha: HEAD });
  await gitlab.submitReview(REPO, 2, { reviewId: "drafts", event: "REQUEST_CHANGES", body: "", headSha: HEAD });
  assert.deepEqual(requests(), [
    write("POST", `${P}/draft_notes/bulk_publish`, { note: "Looks fine.", reviewer_state: "reviewed" }),
    write("POST", `${P}/draft_notes/bulk_publish`, { reviewer_state: "requested_changes" }),
  ]);
});

test("an approval approves the head the reader viewed, then publishes the drafts and the summary", async () => {
  answerWith(gitlabAnswers());
  await gitlab.submitReview(REPO, 2, { reviewId: "drafts", event: "APPROVE", body: "Ship it.", headSha: HEAD });
  assert.deepEqual(requests(), [write("POST", `${P}/approve`, { sha: HEAD }), write("POST", `${P}/draft_notes/bulk_publish`, { note: "Ship it." })]);
});

test("an approval with no drafts and no summary only approves", async () => {
  answerWith(gitlabAnswers());
  await gitlab.submitReview(REPO, 2, { reviewId: null, event: "APPROVE", body: "", headSha: HEAD });
  assert.deepEqual(requests(), [write("POST", `${P}/approve`, { sha: HEAD })]);
});

const failed = (status: number, message: string) => Object.assign(new Error("Command failed"), { code: 1, stdout: JSON.stringify({ message }), stderr: `glab: ${message} (HTTP ${status})\n` });
const timedOut = () => Object.assign(new Error("Command failed"), { code: null, killed: true, signal: "SIGTERM", stdout: "", stderr: "" });

test("an approval GitLab refuses, as on a head that moved, publishes nothing", async () => {
  const answers = gitlabAnswers();
  answerWith((run) => (run.args.includes(`${P}/approve`) ? failed(409, "SHA does not match HEAD of source branch") : answers(run)));
  await assert.rejects(
    gitlab.submitReview(REPO, 2, { reviewId: "drafts", event: "APPROVE", body: "Ship it.", headSha: HEAD }),
    (error) => error instanceof Refusal && error.message === "SHA does not match HEAD of source branch",
  );
  assert.deepEqual(requests(), [write("POST", `${P}/approve`, { sha: HEAD })]);
});

test("a publish that fails after the approval says the approval stands and the comments didn't go", async () => {
  const answers = gitlabAnswers();
  answerWith((run) => (run.args.includes(`${P}/draft_notes/bulk_publish`) ? failed(500, "Unable to publish draft note.") : answers(run)));
  await assert.rejects(
    gitlab.submitReview(REPO, 2, { reviewId: "drafts", event: "APPROVE", body: "", headSha: HEAD }),
    (error) => error instanceof Refusal && error.message === "Approved. Your comments were not published: Unable to publish draft note. Submit them as a comment.",
  );
  assert.deepEqual(requests(), [write("POST", `${P}/approve`, { sha: HEAD }), write("POST", `${P}/draft_notes/bulk_publish`, {})]);
});

test("discarding the review deletes each of the reader's drafts", async () => {
  answerWith(gitlabAnswers());
  await gitlab.discardReview(REPO, 2, "drafts");
  assert.deepEqual(requests(), [read(`${P}/draft_notes?per_page=100&page=1`), write("DELETE", `${P}/draft_notes/301`), write("DELETE", `${P}/draft_notes/302`)]);
});

test("draft and ready are GitLab's mergeRequestSetDraft; close and reopen a PUT of state_event", async () => {
  answerWith(gitlabAnswers());
  for (const change of ["draft", "ready", "close", "reopen"] as const) await gitlab.changePrState(REPO, 2, change);
  const setDraft = (draft: boolean) => write("POST", "graphql", { query: JSON.parse(runs[0].stdin!).query, variables: { projectPath: "test-group1121950/bb-pr-reviews-sandbox", iid: "2", draft } });
  assert.match(JSON.parse(runs[0].stdin!).query, /mergeRequestSetDraft\(input: \{ projectPath: \$projectPath, iid: \$iid, draft: \$draft \}\) \{ errors \}/);
  assert.deepEqual(requests(), [setDraft(true), setDraft(false), write("PUT", P, { state_event: "close" }), write("PUT", P, { state_event: "reopen" })]);
});

test("a draft change GitLab refuses in the mutation's errors is refused in its words", async () => {
  answerWith(() => JSON.stringify({ data: { mergeRequestSetDraft: { errors: ["Only open merge requests can be marked as draft"] } } }));
  await assert.rejects(gitlab.changePrState(REPO, 2, "draft"), (error) => error instanceof Refusal && error.message === "GitLab refused it: Only open merge requests can be marked as draft");
});

test("a write that times out may have happened, so it says so and is never sent again", async () => {
  answerWith(timedOut);
  await assert.rejects(
    gitlab.postConversationComment(REPO, 2, "Thanks"),
    (error) => error instanceof Refusal && error.message === "GitLab didn't answer in time, so it may have happened anyway. Refresh to check before trying again.",
  );
  assert.equal(runs.length, 1);
});

// The six RPCs that send text, each by the adapter operation it calls, given a body GitLab would run.
const QUICK_ACTION = "Looks good.\n/approve";
const textWrites: [string, () => Promise<unknown>][] = [
  ["postComment", () => gitlab.postComment(REPO, 2, { ...lineComment(null, line("new", 7)), body: QUICK_ACTION })],
  ["replyToThread", () => gitlab.postReply(REPO, 2, { threadId: "6a9c1a", commentId: 101, body: QUICK_ACTION })],
  ["postConversationComment", () => gitlab.postConversationComment(REPO, 2, QUICK_ACTION)],
  ["addToReview", () => gitlab.addReviewComment(REPO, 2, { ...lineComment(null, line("new", 7)), body: QUICK_ACTION }, null)],
  ["addReplyToReview", () => gitlab.addReviewReply(REPO, 2, "6a9c1a", "drafts", QUICK_ACTION)],
  ["submitReview", () => gitlab.submitReview(REPO, 2, { reviewId: "drafts", event: "COMMENT", body: QUICK_ACTION, headSha: HEAD })],
];

for (const [rpc, send] of textWrites) {
  test(`${rpc} refuses a quick action before glab runs at all`, async () => {
    answerWith(gitlabAnswers());
    await assert.rejects(send(), (error) => error instanceof Refusal && error.message === "GitLab would run `/approve` as a quick action. Indent the line or put it in backticks.");
    assert.equal(runs.length, 0);
  });
}
