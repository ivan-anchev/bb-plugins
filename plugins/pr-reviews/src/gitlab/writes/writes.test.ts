import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { CommentRequest, LineRef } from "../../comments/comment-schema.ts";
import { reviewSubmittedSchema } from "../../comments/review-schema.ts";
import { repoSchema } from "../../forge/repo.ts";
import { answerFrom, BASE, failed, firstArgs, gatewayFailed, gitlab, glabFailed, HEAD, P, read, requests, runCount, timedOut, write, type GitLab } from "./test-glab.ts";

// The GitLab adapter's comments and state changes, through a fake glab that records each run's argv
// and stdin. The merge request is the sandbox's !2 as gitlab.com served it: cart.js changed (a
// removed line, added lines, context) and notes.md renamed to journal.md, unchanged. The RPC checks
// text for quick actions before the adapter runs (server/rpc-handlers-gitlab.test.ts).
const { forgeFor } = await import("../../forge/forge.ts");

const REPO = repoSchema.parse("gitlab:gitlab.com/test-group1121950/bb-pr-reviews-sandbox");
const adapter = forgeFor(REPO);
const WEB_URL = "https://gitlab.com/test-group1121950/bb-pr-reviews-sandbox/-/merge_requests/2";
const SHAS = { base_sha: BASE, start_sha: BASE, head_sha: HEAD };
// sha1("cart.js"), which every line code on the file starts with.
const CART = "5fb51018983e64cdb56d75f0887a09654024e710";

// The pinned diff every note on the diff is placed on: the head, the diff, the head again.
const PINNED = [read(P), read(`${P}/raw_diffs`), read(P)];

const line = (side: LineRef["side"], number: number): LineRef => ({ side, line: number });
const lineComment = (start: LineRef | null, end: LineRef, path = "cart.js"): CommentRequest => ({ kind: "line", commit: HEAD, path, start, end, body: "Why?" });

test("every run names its host, and every request is to an encoded endpoint under it", async () => {
  answerFrom(gitlab());
  await adapter.postConversationComment(REPO, 2, "Thanks");
  assert.deepEqual(firstArgs().slice(0, 3), ["api", "--hostname", "gitlab.com"]);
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
    answerFrom(gitlab());
    const posted = await adapter.postComment(REPO, 2, request);
    assert.deepEqual(requests(), [...PINNED, write("POST", `${P}/discussions`, { body: "Why?", position })]);
    assert.deepEqual(posted, { url: `${WEB_URL}#note_101` });
  });

  test(`addReviewComment: ${name}, as a draft, POST P/draft_notes`, async () => {
    answerFrom(gitlab());
    await adapter.addReviewComment(REPO, 2, request, null);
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
    answerFrom(gitlab());
    await assert.rejects(adapter.postComment(REPO, 2, request), (error) => error instanceof Refusal && /Refresh, then/.test(error.message));
    assert.deepEqual(requests(), PINNED, "only the reads ran");
  }
});

// cart.js with two hunks: lines 1–3 changed, then lines 20–22.
const TWO_HUNKS = `diff --git a/cart.js b/cart.js
index 1111111..2222222 100644
--- a/cart.js
+++ b/cart.js
@@ -1,3 +1,3 @@
 a
-b
+B
 c
@@ -20,3 +20,3 @@
 t
-u
+U
 v
`;

test("a range is a forward stretch of one hunk: one across two hunks, or backwards, is refused with no write", async () => {
  for (const request of [lineComment(line("new", 2), line("new", 21)), lineComment(line("new", 3), line("new", 1))]) {
    for (const send of [() => adapter.postComment(REPO, 2, request), () => adapter.addReviewComment(REPO, 2, request, null)]) {
      answerFrom(gitlab({ diff: TWO_HUNKS }));
      await assert.rejects(send(), (error) => error instanceof Refusal && /one stretch of a single hunk/.test(error.message));
      assert.deepEqual(requests(), PINNED, "only the reads ran");
    }
  }
});

test("a comment or a draft on a head that has moved is refused, with no write", async () => {
  for (const send of [() => adapter.postComment(REPO, 2, lineComment(null, line("new", 7))), () => adapter.addReviewComment(REPO, 2, lineComment(null, line("new", 7)), null)]) {
    answerFrom(gitlab({ head: "e".repeat(40) }));
    await assert.rejects(send(), (error) => error instanceof Refusal && error.message === "The merge request has new commits. Refresh, then comment.");
    assert.deepEqual(requests(), PINNED);
  }
});

test("a reply posts in its discussion, a conversation comment on the merge request, each to its note's page", async () => {
  answerFrom(gitlab());
  const reply = await adapter.postReply(REPO, 2, { threadId: "6a9c1a", commentId: 101, body: "Because." });
  const comment = await adapter.postConversationComment(REPO, 2, "Thanks");
  assert.deepEqual(requests(), [write("POST", `${P}/discussions/6a9c1a/notes`, { body: "Because." }), write("POST", `${P}/notes`, { body: "Thanks" })]);
  assert.deepEqual([reply, comment], [{ url: `${WEB_URL}#note_102` }, { url: `${WEB_URL}#note_103` }]);
});

test("a drafted reply joins its discussion: POST P/draft_notes with in_reply_to_discussion_id", async () => {
  answerFrom(gitlab());
  await adapter.addReviewReply(REPO, 2, "6a9c1a", "drafts:301", "And this?");
  assert.deepEqual(requests(), [write("POST", `${P}/draft_notes`, { note: "And this?", in_reply_to_discussion_id: "6a9c1a" })]);
});

test("draft and ready are GitLab's mergeRequestSetDraft; close and reopen a PUT of state_event", async () => {
  answerFrom(gitlab());
  for (const change of ["draft", "ready", "close", "reopen"] as const) await adapter.changePrState(REPO, 2, change);
  const [first] = requests();
  assert.match(first.body.query, /mergeRequestSetDraft\(input: \{ projectPath: \$projectPath, iid: \$iid, draft: \$draft \}\) \{ errors \}/);
  const setDraft = (draft: boolean) => write("POST", "graphql", { query: first.body.query, variables: { projectPath: "test-group1121950/bb-pr-reviews-sandbox", iid: "2", draft } });
  assert.deepEqual(requests(), [setDraft(true), setDraft(false), write("PUT", P, { state_event: "close" }), write("PUT", P, { state_event: "reopen" })]);
});

test("a draft change GitLab refuses in the mutation's errors is refused in its words", async () => {
  answerFrom(gitlab({ setDraftErrors: ["Only open merge requests can be marked as draft"] }));
  await assert.rejects(adapter.changePrState(REPO, 2, "draft"), (error) => error instanceof Refusal && error.message === "GitLab refused it: Only open merge requests can be marked as draft");
});

// How every write's failure is classed, by its status: a 4xx is GitLab's refusal, given before it
// acts; a 5xx of any body, a timeout, or a success that isn't JSON may have happened.
const MAY_HAVE_HAPPENED = "GitLab didn't confirm it, so it may have happened anyway. Refresh to check before trying again.";
const answered: [string, (state: GitLab) => void, string][] = [
  ["a 400", (state) => state.failing.set("POST P/notes", failed(400, "note is missing")), "note is missing"],
  ["a 403", (state) => state.failing.set("POST P/notes", failed(403, "403 Forbidden")), "403 Forbidden"],
  ["a 404", (state) => state.failing.set("POST P/notes", failed(404, "404 Not found")), "404 Not found"],
  ["a 422", (state) => state.failing.set("POST P/notes", failed(422, "Note can't be blank")), "Note can't be blank"],
  ["an HTML 500", (state) => state.failing.set("POST P/notes", glabFailed(500, "<html><body>500</body></html>", "glab: HTTP 500\n")), MAY_HAVE_HAPPENED],
  ["a JSON 500", (state) => state.failing.set("POST P/notes", failed(500, "500 Internal Server Error")), MAY_HAVE_HAPPENED],
  ["a 502", (state) => state.failing.set("POST P/notes", gatewayFailed(502)), MAY_HAVE_HAPPENED],
  ["a 503", (state) => state.failing.set("POST P/notes", failed(503, "503 Service Unavailable")), MAY_HAVE_HAPPENED],
  ["a 504", (state) => state.failing.set("POST P/notes", gatewayFailed(504)), MAY_HAVE_HAPPENED],
  ["a timeout", (state) => state.failing.set("POST P/notes", timedOut()), MAY_HAVE_HAPPENED],
  ["a 2xx that isn't JSON", (state) => state.answers.set("POST P/notes", "<html><body>Signed in</body></html>"), MAY_HAVE_HAPPENED],
];
for (const [what, answer, told] of answered) {
  test(`a write answered with ${what} tells the reader: ${told === MAY_HAVE_HAPPENED ? "it may have happened" : "GitLab's refusal"}, and is sent once`, async () => {
    const state = gitlab();
    answer(state);
    answerFrom(state);
    await assert.rejects(adapter.postConversationComment(REPO, 2, "Thanks"), (error) => error instanceof Refusal && error.message === told);
    assert.equal(runCount(), 1);
  });
}

test("a write that times out may have happened, so it says so and is never sent again", async () => {
  const state = gitlab();
  state.failing.set("POST P/notes", timedOut());
  answerFrom(state);
  await assert.rejects(
    adapter.postConversationComment(REPO, 2, "Thanks"),
    (error) => error instanceof Refusal && error.message === "GitLab didn't confirm it, so it may have happened anyway. Refresh to check before trying again.",
  );
  assert.equal(runCount(), 1);
});

// Criterion 8, for every write: each route that doesn't answer in time.
const timedOutWrites: [string, string, () => Promise<unknown>][] = [
  ["a line comment", "POST P/discussions", () => adapter.postComment(REPO, 2, lineComment(null, line("new", 7)))],
  ["a reply", "POST P/discussions/6a9c1a/notes", () => adapter.postReply(REPO, 2, { threadId: "6a9c1a", commentId: 101, body: "Because." })],
  ["a draft", "POST P/draft_notes", () => adapter.addReviewComment(REPO, 2, lineComment(null, line("new", 7)), null)],
  ["a drafted reply", "POST P/draft_notes", () => adapter.addReviewReply(REPO, 2, "6a9c1a", "drafts:301", "And this?")],
  ["an approval", "POST P/approve", () => adapter.submitReview(REPO, 2, { reviewId: "drafts:301", event: "APPROVE", body: "", headSha: HEAD })],
  ["a publish", "POST P/draft_notes/bulk_publish", () => adapter.submitReview(REPO, 2, { reviewId: "drafts:301", event: "COMMENT", body: "", headSha: HEAD })],
  ["a discard", "DELETE P/draft_notes/301", () => adapter.discardReview(REPO, 2, "drafts:301")],
  ["a close", "PUT P", () => adapter.changePrState(REPO, 2, "close")],
  ["a draft change", "POST graphql", () => adapter.changePrState(REPO, 2, "draft")],
];

// What a write tells the reader: its refusal, or the caveat of a review the forge may have taken, which a publish answers with.
const toldOf = (send: () => Promise<unknown>): Promise<string | null> =>
  send().then(
    (result) => {
      const submitted = reviewSubmittedSchema.parse(result);
      return submitted.kind === "taken" ? null : submitted.caveat;
    },
    (error: unknown) => (error instanceof Refusal ? error.message : null),
  );

for (const [what, route, send] of timedOutWrites) {
  test(`${what} that doesn't answer in time says it may have happened, sent once`, async () => {
    const state = gitlab({ drafts: [{ id: 301, note: "Why?" }] });
    state.failing.set(route, timedOut());
    answerFrom(state);
    assert.match((await toldOf(send)) ?? "no words", /may have happened/);
    const [method, endpoint] = route.split(" ");
    assert.equal(requests().filter((request) => request.args[0] === "--include" && request.args[2] === method && request.args[3] === endpoint.replace("P", P)).length, 1);
  });
}
