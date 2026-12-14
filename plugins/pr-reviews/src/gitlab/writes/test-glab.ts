// Tests only: a fake glab under the GitLab adapter, recording each run's argv and what it read on
// stdin, answered as gitlab.com does for the sandbox's !2. Import it before the adapter: it mocks
// the module the runner starts processes through.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock } from "node:test";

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
        const included = args.includes("--include");
        if (stdout instanceof Error) throw included ? withStatusLine(stdout) : stdout;
        return { stdout: included ? includedOf(200, stdout) : stdout, stderr: "" };
      });
      return Object.assign(settled, { child: { stdin } });
    },
  },
});

/** `body` as `glab api --include` prints a response with `status`: its status line, headers with CRLFs, a blank line, the body (recorded from glab 1.138). */
const includedOf = (status: number, body: string) => `HTTP/1.1 ${status} Status\nContent-Type: application/json\r\nDate: Sun, 13 Dec 2026 19:40:36 GMT\r\n\r\n${body}`;

/** A failure GitLab or a gateway answered (glabFailed), printed with its status line as --include prints it; any other as it is. */
const withStatusLine = (failure: Error) =>
  "status" in failure && "stdout" in failure ? Object.assign(new Error(failure.message), { ...failure, stdout: includedOf(Number(failure.status), String(failure.stdout)) }) : failure;

export const P = "projects/test-group1121950%2Fbb-pr-reviews-sandbox/merge_requests/2";
export const BASE = "1775349936b77c6cb83a99d22e42c9c3e9efc4f9";
export const HEAD = "da16e76dc85675c50c9e12fd2ae4e08d59e85fa0";
export const RAW_DIFF = readFileSync(new URL("./fixtures/raw-diff-2.patch", import.meta.url), "utf8");

/** A draft note: its id and text. */
export type Draft = { id: number; note: string };

// A draft as GitLab lists it: on the conversation, with the position GitLab gives an unpositioned one.
const listed = ({ id, note }: Draft) => ({ id, note, discussion_id: null, position: { base_sha: null, start_sha: null, head_sha: null, old_path: null, new_path: null, position_type: "text" } });

/**
 * gitlab.com as the adapter meets it: the merge request's head and diff, the reader's drafts, which
 * a draft adds to (as 201) and a publish or a delete removes, and the reader's state as a reviewer, after `otherReviewers` others
 * in the reviewers list. `failing` answers a route ("POST P/approve") with a failure instead, and
 * `answers` with a success's stdout; `keeps` names drafts a publish leaves behind; `setDraftErrors`
 * are the reasons a draft change is refused for, in the mutation's answer.
 */
export type GitLab = {
  head: string;
  diff: string;
  drafts: Draft[];
  reviewerState: string;
  otherReviewers: number;
  failing: Map<string, Error>;
  answers: Map<string, string>;
  keeps: number[];
  setDraftErrors: string[];
};

export function gitlab(state: Partial<GitLab> = {}): GitLab {
  return { head: HEAD, diff: RAW_DIFF, drafts: [], reviewerState: "reviewed", otherReviewers: 0, failing: new Map(), answers: new Map(), keeps: [], setDraftErrors: [], ...state };
}

// GitLab's default page, for a list read with no per_page.
const DEFAULT_PER_PAGE = 20;

/** The page of `items` an endpoint's `page` and `per_page` ask for, as GitLab serves a paginated list. */
function pageOf<T>(items: readonly T[], endpoint: string): T[] {
  const query = new URLSearchParams(endpoint.split("?")[1] ?? "");
  const perPage = Number(query.get("per_page") ?? DEFAULT_PER_PAGE);
  const page = Number(query.get("page") ?? 1);
  return items.slice((page - 1) * perPage, page * perPage);
}

// More runs than any one write makes: a read that pages forever stops here and fails its test.
const RUN_LIMIT = 50;

/** Answers every run from `state`, recording the runs from none. */
export function answerFrom(state: GitLab): void {
  runs.length = 0;
  answer = ({ args, stdin }) => {
    const [method, endpoint] = args.includes("--method") ? [args[args.indexOf("--method") + 1], args[args.indexOf("--method") + 2]] : ["GET", args.at(-1)!];
    const route = `${method} ${endpoint.replace(P, "P")}`;
    if (runs.length > RUN_LIMIT) return assert.fail(`over ${RUN_LIMIT} runs, the last ${route}`);
    const failure = state.failing.get(route);
    const published = state.answers.get(route);
    if (route === "POST P/draft_notes/bulk_publish" && (failure !== undefined || published !== undefined)) state.drafts = state.drafts.filter((draft) => state.keeps.includes(draft.id));
    if (failure !== undefined) return failure;
    if (published !== undefined) return published;
    // GitLab's draft_notes list isn't paginated: it answers every draft, whatever page it is asked for.
    if (route.startsWith("GET P/draft_notes")) return JSON.stringify(state.drafts.map(listed));
    if (route.startsWith("GET P/reviewers")) {
      const others = Array.from({ length: state.otherReviewers }, (_, index) => ({ user: { username: `reviewer${index + 1}` }, state: "unreviewed" }));
      return JSON.stringify(pageOf([...others, { user: { username: "ivan.anchev23" }, state: state.reviewerState }], route));
    }
    switch (route) {
      case "GET P":
        return JSON.stringify({ diff_refs: { base_sha: BASE, start_sha: BASE, head_sha: state.head } });
      case "GET P/raw_diffs":
        return state.diff;
      case "POST P/discussions":
        return JSON.stringify({ id: "6a9c1a", notes: [{ id: 101 }] });
      case "POST P/discussions/6a9c1a/notes":
        return JSON.stringify({ id: 102 });
      case "POST P/notes":
        return JSON.stringify({ id: 103 });
      case "POST P/draft_notes":
        state.drafts.push({ id: 201, note: JSON.parse(stdin!).note });
        return JSON.stringify({ id: 201 });
      case "POST P/draft_notes/bulk_publish":
        state.drafts = state.drafts.filter((draft) => state.keeps.includes(draft.id));
        return "";
      case "POST P/approve":
        return JSON.stringify({ id: 9, approved: true });
      case "GET user":
        return JSON.stringify({ username: "ivan.anchev23" });
      case "PUT P":
        return JSON.stringify({ iid: 2 });
      case "POST graphql":
        return JSON.stringify({ data: { mergeRequestSetDraft: { errors: state.setDraftErrors } } });
    }
    const deleted = /^DELETE P\/draft_notes\/(\d+)$/.exec(route);
    if (deleted !== null) {
      state.drafts = state.drafts.filter((draft) => draft.id !== Number(deleted[1]));
      return "";
    }
    return assert.fail(`unexpected ${route}`);
  };
}

/** Each run as the request it made: a read's endpoint, or a write's method, endpoint and JSON body. */
export const requests = () => runs.map(({ args, stdin }) => ({ args: args.slice(3), body: stdin === null ? null : JSON.parse(stdin) }));
export const runCount = () => runs.length;
export const firstArgs = () => runs[0].args;
export const read = (endpoint: string) => ({ args: [endpoint], body: null });
export const write = (method: string, endpoint: string, body: object | null = null) => ({ args: ["--include", "--method", method, endpoint, ...(body === null ? [] : ["--input", "-"])], body });

/**
 * A run of glab that GitLab, or a gateway in front of it, answered with HTTP `status`: `body` is the
 * response's body and `stderr` glab's summary of it. The fake glab prints the status line too when
 * the run asked for it (--include).
 */
export const glabFailed = (status: number, body: string, stderr: string) => Object.assign(new Error("Command failed"), { code: 1, status, stdout: body, stderr });

/** GitLab's REST error `message` with `status`, as glab 1.138 reports it. */
export const failed = (status: number, message: string) => glabFailed(status, JSON.stringify({ message }), `glab: ${message} (HTTP ${status})\n`);

/** A gateway's HTML page with `status`, of which glab 1.138 says only the status. */
export const gatewayFailed = (status: number) => glabFailed(status, `<html><body><h1>${status} Gateway Time-out</h1></body></html>\n`, `glab: HTTP ${status}\n`);
export const timedOut = () => Object.assign(new Error("Command failed"), { code: null, killed: true, signal: "SIGTERM", stdout: "", stderr: "" });
