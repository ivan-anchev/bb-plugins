import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import { placeThreads } from "../../comments/place-threads.ts";
import type { ReviewThread } from "../../comments/thread-schema.ts";
import { diffRowsOf } from "../../diff/diff-rows.ts";
import { parsePrDiff } from "../../diff/parse-pr-diff.ts";
import { repoSchema } from "../../forge/repo.ts";

// A merge request's comments as the GitLab adapter reads them, through a fake glab that records
// each run and answers it with what gitlab.com answered for the sandbox's throwaway !5: six diff
// threads (an added line, a context line, a removed line resolved, a range, a whole file, a reply
// chain), a thread and a comment on the conversation, three system notes, and three drafts. Its
// reviewers and the reader's approval right were recorded later, from the same merge request.
type Run = { args: string[]; stdin: string | null };
const runs: Run[] = [];
let answer: (run: Run) => unknown = () => assert.fail("no answer set");
mock.module("@get-bb/plugin-sdk/process", {
  namedExports: {
    experimental_hostToolchain: { environment: (env: Record<string, string | undefined>) => ({ ...env }) },
    experimental_execHostFile: (command: string, args: string[]) => {
      assert.equal(command, "glab");
      const run: Run = { args, stdin: null };
      runs.push(run);
      const stdin = { on: () => stdin, end: (input: string) => void (run.stdin = input) };
      const settled = Promise.resolve().then(() => ({ stdout: JSON.stringify(answer(run)), stderr: "" }));
      return Object.assign(settled, { child: { stdin } });
    },
  },
});
const { forgeFor } = await import("../../forge/forge.ts");

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const DISCUSSIONS: unknown[] = JSON.parse(fixture("discussions.json"));
const DRAFTS: unknown[] = JSON.parse(fixture("draft-notes.json"));
const ANSWER = JSON.parse(fixture("comments-answer.json"));

const REPO = repoSchema.parse("gitlab:gitlab.com/test-group1121950/bb-pr-reviews-sandbox");
const gitlab = forgeFor(REPO);
const WEB_URL = "https://gitlab.com/test-group1121950/bb-pr-reviews-sandbox/-/merge_requests/5";
const HEAD = "9b2dc55180b467f564eb29b086b9afc39821818d";

type Answers = { discussions?: unknown[][]; drafts?: unknown[]; graphql?: unknown };

/** Answers each read: the discussions page by page, the drafts, and the GraphQL document. */
function answerWith({ discussions = [DISCUSSIONS], drafts = DRAFTS, graphql = ANSWER }: Answers = {}) {
  runs.length = 0;
  answer = ({ args }) => {
    if (args.includes("graphql")) return graphql;
    const endpoint = args.find((arg) => arg.startsWith("projects/")) ?? assert.fail(`no endpoint in ${args.join(" ")}`);
    // GitLab's draft_notes list isn't paginated: it answers every draft, whatever page it is asked for.
    if (/\/draft_notes(\?|$)/.test(endpoint)) return runs.length > 50 ? assert.fail("the drafts read never ends") : drafts;
    const page = Number(new URLSearchParams(endpoint.split("?")[1]).get("page"));
    if (endpoint.includes("/discussions?")) return discussions[page - 1] ?? [];
    return assert.fail(`unexpected ${endpoint}`);
  };
}

const threadOf = (threads: ReviewThread[], body: string) => threads.find((thread) => thread.comments[0].body === body) ?? assert.fail(`no thread "${body}"`);

test("each diff thread is placed on its row of the merge request's diff, or at its file", async () => {
  answerWith();
  const { threads } = await gitlab.readPrComments(REPO, 5);
  const files = parsePrDiff(fixture("raw-diff.patch"));
  const placed = (body: string) => {
    const thread = threadOf(threads, body);
    const file = files.find((candidate) => candidate.path === thread.path) ?? assert.fail(`no file ${thread.path}`);
    const { lines, file: atFile } = placeThreads([thread], file.path, HEAD, diffRowsOf(file, null));
    return lines.length === 1 ? { at: lines[0].at, file: null } : { at: null, file: atFile[0]?.why };
  };

  assert.deepEqual(placed("On an added line: isEmpty is new."), { at: { side: "new", line: 7 }, file: null });
  assert.deepEqual(placed("On a context line: sum starts at zero."), { at: { side: "new", line: 2 }, file: null });
  assert.deepEqual(placed("On a removed line: the old price-only sum."), { at: { side: "old", line: 3 }, file: null });
  assert.deepEqual(placed("On a range: the whole isEmpty function."), { at: { side: "new", line: 9 }, file: null });
  assert.deepEqual(placed("On the whole file."), { at: null, file: "file" });
  assert.deepEqual(threadOf(threads, "On a range: the whole isEmpty function.").subject, {
    kind: "lines",
    anchors: [{ commit: HEAD, start: { side: "new", line: 7 }, end: { side: "new", line: 9 } }],
    excerpt: [],
  });
  assert.deepEqual(
    threadOf(threads, "A reply chain starts here.").comments.map((comment) => comment.body),
    ["A reply chain starts here.", "First reply.", "Second reply."],
  );
});

test("a thread's id is its discussion's, each comment's id its note's and its url the note on the merge request's page", async () => {
  answerWith();
  const { threads } = await gitlab.readPrComments(REPO, 5);
  const thread = threadOf(threads, "On a context line: sum starts at zero.");
  assert.equal(thread.id, "bf14509df4667d6a322f70fd9bedcdfc98c7713a");
  assert.deepEqual(thread.comments[0], {
    id: 4458853433,
    url: `${WEB_URL}#note_4458853433`,
    author: { login: "ivan.anchev23", bot: false },
    body: "On a context line: sum starts at zero.",
    createdAt: "2026-12-11T12:52:10.814Z",
    pending: false,
  });
});

test("a resolved thread carries who resolved it; an open one carries no one", async () => {
  answerWith();
  const { threads } = await gitlab.readPrComments(REPO, 5);
  assert.equal(threadOf(threads, "On a removed line: the old price-only sum.").resolvedBy, "ivan.anchev23");
  assert.equal(threadOf(threads, "On an added line: isEmpty is new.").resolvedBy, null);
});

test("the conversation's notes are comments in order, and each system note is GitLab's line with its body unchanged", async () => {
  answerWith({ drafts: [] });
  const { timeline } = await gitlab.readPrComments(REPO, 5);
  assert.deepEqual(
    timeline.map((item) => (item.kind === "comment" ? ["comment", item.comment.body] : item.kind === "system" ? ["system", item.actor, item.body, item.createdAt] : assert.fail(item.kind))),
    [
      ["comment", "A thread on the conversation, on no file."],
      ["comment", "A reply on the conversation."],
      ["comment", "A plain comment on the conversation."],
      ["system", "ivan.anchev23", "marked this merge request as **draft**", "2026-12-11T12:52:24.546Z"],
      ["system", "ivan.anchev23", "marked this merge request as **ready**", "2026-12-11T12:52:25.765Z"],
      ["system", "ivan.anchev23", "requested review from @ivan.anchev23", "2026-12-11T12:52:27.139Z"],
    ],
  );
});

test("drafts are the reader's pending review: a positioned one a new thread, a reply one in its thread, the rest on the conversation", async () => {
  answerWith();
  const { threads, timeline, viewer } = await gitlab.readPrComments(REPO, 5);
  const draft = (id: number, body: string) => ({ id, url: WEB_URL, author: { login: "ivan.anchev23", bot: false }, body, createdAt: null, pending: true });

  assert.deepEqual(threadOf(threads, "Pending: on return sum."), {
    id: "draft_92282926",
    path: "cart.js",
    resolvedBy: null,
    outdated: false,
    subject: { kind: "lines", anchors: [{ commit: HEAD, start: null, end: { side: "new", line: 4 } }], excerpt: [] },
    comments: [draft(92282926, "Pending: on return sum.")],
  });
  assert.deepEqual(threadOf(threads, "On a context line: sum starts at zero.").comments.at(-1), draft(92282930, "Pending reply on the context thread."), "after the published comments");
  assert.deepEqual(timeline.at(-1), { kind: "comment", id: "draft_92282932", comment: draft(92282932, "Pending conversation comment.") });
  assert.deepEqual(viewer, { author: true, pendingReviewId: "drafts:92282926,92282930,92282932", events: ["COMMENT"] }, "its author, who may not approve, comments; the review names its drafts");

  answerWith({ drafts: [] });
  assert.equal((await gitlab.readPrComments(REPO, 5)).viewer.pendingReviewId, null, "no draft, no pending review");
});

test("the reader submits as GitLab lets them: approve when it allows, request changes as a listed reviewer who didn't write it and may approve", async () => {
  const eventsFor = async ({ author, canApprove, reviewers }: { author: string; canApprove: boolean; reviewers: string[] }) => {
    const mr = { ...ANSWER.data.project.mergeRequest, author: { username: author }, userPermissions: { canApprove }, reviewers: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: reviewers.map((username) => ({ username })) } };
    answerWith({ graphql: { data: { ...ANSWER.data, project: { mergeRequest: mr } } } });
    return (await gitlab.readPrComments(REPO, 5)).viewer.events;
  };
  assert.deepEqual(await eventsFor({ author: "ivan.anchev23", canApprove: false, reviewers: ["ivan.anchev23"] }), ["COMMENT"], "the author, even listed as a reviewer");
  assert.deepEqual(await eventsFor({ author: "kakbemomche", canApprove: true, reviewers: [] }), ["COMMENT", "APPROVE"], "a reader who can approve");
  assert.deepEqual(await eventsFor({ author: "kakbemomche", canApprove: true, reviewers: ["ivan.anchev23"] }), ["COMMENT", "APPROVE", "REQUEST_CHANGES"], "a listed reviewer");
  assert.deepEqual(await eventsFor({ author: "kakbemomche", canApprove: false, reviewers: ["kakbemomche"] }), ["COMMENT"], "a reader who is neither");
  assert.deepEqual(await eventsFor({ author: "kakbemomche", canApprove: false, reviewers: ["ivan.anchev23"] }), ["COMMENT"], "a listed reviewer who may not approve, whose request GitLab wouldn't record");
});

test("only GitLab's bot flag makes an author a bot, read for the authors the notes name", async () => {
  const users = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ username: "ivan.anchev23", bot: true }] };
  answerWith({ graphql: { data: { ...ANSWER.data, users } } });
  const bot = await gitlab.readPrComments(REPO, 5);
  assert.ok(bot.threads.flatMap((thread) => thread.comments).filter((comment) => !comment.pending).every((comment) => comment.author.bot));

  answerWith();
  const person = await gitlab.readPrComments(REPO, 5);
  assert.ok(person.threads.flatMap((thread) => thread.comments).every((comment) => !comment.author.bot));
  const graphql = runs.find((run) => run.args.includes("graphql")) ?? assert.fail("no GraphQL read");
  assert.deepEqual(JSON.parse(graphql.stdin ?? "").variables, { projectPath: "test-group1121950/bb-pr-reviews-sandbox", iid: "5", usernames: ["ivan.anchev23"] });
});

test("the discussions are read whole, page by page, until a short page", async () => {
  const discussion = (id: number) => ({ id: `d${id}`, individual_note: true, notes: [{ id, type: null, body: `Comment ${id}`, author: { username: "kakbemomche" }, created_at: "2026-12-11T12:00:00Z", system: false, resolvable: false }] });
  const pages = [0, 100, 200].map((start) => Array.from({ length: start === 200 ? 7 : 100 }, (_, index) => discussion(start + index + 1)));
  answerWith({ discussions: pages, drafts: [] });

  const { timeline } = await gitlab.readPrComments(REPO, 5);

  assert.equal(timeline.length, 207);
  assert.deepEqual(
    runs.flatMap((run) => run.args).filter((arg) => arg.includes("/discussions?")),
    [1, 2, 3].map((page) => `projects/test-group1121950%2Fbb-pr-reviews-sandbox/merge_requests/5/discussions?per_page=100&page=${page}`),
  );
});

/** A draft note on the conversation as GitLab's draft_notes list returns it, wire fields and all, with the position it gives an unpositioned one. */
type ConversationDraftRow = {
  id: number;
  author_id: number;
  merge_request_id: number;
  resolve_discussion: boolean;
  discussion_id: string | null;
  note: string;
  commit_id: string | null;
  line_code: string | null;
  position: { base_sha: null; start_sha: null; head_sha: null; old_path: null; new_path: null; position_type: "text"; old_line: null; new_line: null; line_range: null };
};

// The sandbox's draft on the conversation, as draft-notes.json recorded it.
const CONVERSATION_DRAFT: ConversationDraftRow = {
  id: 92282932,
  author_id: 45448604,
  merge_request_id: 586511978,
  resolve_discussion: false,
  discussion_id: null,
  note: "Pending conversation comment.",
  commit_id: null,
  line_code: null,
  position: { base_sha: null, start_sha: null, head_sha: null, old_path: null, new_path: null, position_type: "text", old_line: null, new_line: null, line_range: null },
};

test("a reader's 150 drafts are read in one request, since GitLab lists them all at once, each once", async () => {
  const drafts = Array.from({ length: 150 }, (_, index): ConversationDraftRow => ({ ...CONVERSATION_DRAFT, id: 9000 + index, note: `Draft ${index}.` }));
  answerWith({ drafts });

  const { timeline, viewer } = await gitlab.readPrComments(REPO, 5);

  const ids = timeline.flatMap((item) => (item.kind === "comment" && item.comment.pending ? [item.comment.id] : []));
  assert.equal(ids.length, 150);
  assert.equal(new Set(ids).size, 150, "no draft twice");
  assert.equal(viewer.pendingReviewId, `drafts:${drafts.map((draft) => draft.id).join(",")}`);
  assert.deepEqual(
    runs.flatMap((run) => run.args).filter((arg) => arg.includes("/draft_notes")),
    ["projects/test-group1121950%2Fbb-pr-reviews-sandbox/merge_requests/5/draft_notes"],
  );
});

test("a range GitLab starts on no line, as on a hunk header, is a thread on its own line, in a discussion and in a draft alike; a draft on no line is on the conversation", async () => {
  // Recorded from the sandbox's !2, its author made up: a range sent as GitLab's web UI sends one
  // that starts on a hunk header, whose numbers are null, as a discussion and as a draft, a note sent
  // without an old path, and a draft sent with a file but no line.
  const SANDBOX_HEAD = "da16e76dc85675c50c9e12fd2ae4e08d59e85fa0";
  answerWith({ discussions: [JSON.parse(fixture("discussions-sparse-positions.json"))], drafts: JSON.parse(fixture("draft-notes-sparse-positions.json")) });
  const { threads, timeline } = await gitlab.readPrComments(REPO, 5);
  const onLineSeven = { kind: "lines", anchors: [{ commit: SANDBOX_HEAD, start: null, end: { side: "new", line: 7 } }], excerpt: [] };
  assert.deepEqual(
    threads.map((thread) => [thread.comments[0].body, thread.path, thread.subject]),
    [
      ["Range starting on the hunk header (BBP-49 fixture)", "cart.js", onLineSeven],
      ["BBP-49 probe: no old_path", "cart.js", onLineSeven],
      ["Draft on a range starting on the hunk header (BBP-49 fixture)", "cart.js", onLineSeven],
    ],
  );
  assert.deepEqual(
    timeline.flatMap((item) => (item.kind === "comment" && item.comment.pending ? [item.comment.body] : [])),
    ["Draft on a file with no line (BBP-49 fixture)"],
  );
});

test("a merge request the reader can't see, or whose diff GitLab is still preparing, is refused in words", async () => {
  answerWith({ graphql: { data: { ...ANSWER.data, project: { mergeRequest: null } } } });
  await assert.rejects(gitlab.readPrComments(REPO, 5), (error) => error instanceof Refusal && /no merge request !5/.test(error.message));

  const preparing = { ...ANSWER.data.project.mergeRequest, diffRefs: null };
  answerWith({ graphql: { data: { ...ANSWER.data, project: { mergeRequest: preparing } } } });
  await assert.rejects(gitlab.readPrComments(REPO, 5), (error) => error instanceof Refusal && /still preparing/.test(error.message));
});

test("after a push that changes one thread's line, that thread is outdated at the old head and the rest move to the new one; GitLab's lines are in time order", async () => {
  const NEW_HEAD = "3bd75db3422a74513f929f81f6bc384b0ca38967";
  answerWith({ discussions: [JSON.parse(fixture("discussions-after-push.json"))], drafts: [], graphql: JSON.parse(fixture("comments-answer-after-push.json")) });
  const { threads, timeline } = await gitlab.readPrComments(REPO, 5);
  const placement = (body: string) => {
    const thread = threadOf(threads, body);
    return { outdated: thread.outdated, commit: thread.subject.kind === "lines" ? thread.subject.anchors[0].commit : null };
  };

  assert.deepEqual(placement("On an added line: isEmpty is new."), { outdated: true, commit: HEAD });
  assert.deepEqual(placement("On a context line: sum starts at zero."), { outdated: false, commit: NEW_HEAD });
  assert.equal(threadOf(threads, "On an added line: isEmpty is new.").comments.length, 1, "GitLab's line in the thread is not a comment");
  const times = timeline.map((item) => (item.kind === "system" ? item.createdAt : item.kind === "comment" ? item.comment.createdAt : assert.fail(item.kind)));
  assert.deepEqual(times, [...times].sort(), "oldest first");
  const last = timeline.at(-1);
  assert.ok(last?.kind === "system" && last.body.startsWith("added 1 commit"), "the push is the latest line");
});
