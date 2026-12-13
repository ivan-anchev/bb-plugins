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
        if (stdout instanceof Error) throw stdout;
        return { stdout, stderr: "" };
      });
      return Object.assign(settled, { child: { stdin } });
    },
  },
});

export const P = "projects/test-group1121950%2Fbb-pr-reviews-sandbox/merge_requests/2";
export const BASE = "1775349936b77c6cb83a99d22e42c9c3e9efc4f9";
export const HEAD = "da16e76dc85675c50c9e12fd2ae4e08d59e85fa0";
export const RAW_DIFF = readFileSync(new URL("./fixtures/raw-diff-2.patch", import.meta.url), "utf8");

/** A draft note as GitLab lists it. */
export type Draft = { id: number; note: string };

/**
 * gitlab.com as the adapter meets it: the merge request's head and diff, the reader's drafts, which
 * a publish or a delete removes, and the reader's state as a reviewer. `failing` answers a route
 * ("POST P/approve") with a failure instead; `keeps` names drafts a publish leaves behind;
 * `setDraftErrors` are the reasons a draft change is refused for, in the mutation's answer.
 */
export type GitLab = { head: string; diff: string; drafts: Draft[]; reviewerState: string; failing: Map<string, Error>; keeps: number[]; setDraftErrors: string[] };

export function gitlab(state: Partial<GitLab> = {}): GitLab {
  return { head: HEAD, diff: RAW_DIFF, drafts: [], reviewerState: "reviewed", failing: new Map(), keeps: [], setDraftErrors: [], ...state };
}

/** Answers every run from `state`, recording the runs from none. */
export function answerFrom(state: GitLab): void {
  runs.length = 0;
  answer = ({ args }) => {
    const [method, endpoint] = args.includes("--method") ? [args[args.indexOf("--method") + 1], args[args.indexOf("--method") + 2]] : ["GET", args.at(-1)!];
    const route = `${method} ${endpoint.replace(P, "P")}`;
    const failure = state.failing.get(route);
    if (failure !== undefined) {
      if (route === "POST P/draft_notes/bulk_publish") state.drafts = state.drafts.filter((draft) => state.keeps.includes(draft.id));
      return failure;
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
        return JSON.stringify({ id: 201 });
      case "POST P/draft_notes/bulk_publish":
        state.drafts = state.drafts.filter((draft) => state.keeps.includes(draft.id));
        return "";
      case "POST P/approve":
        return JSON.stringify({ id: 9, approved: true });
      case "GET P/draft_notes?per_page=100&page=1":
        return JSON.stringify(state.drafts);
      case "GET user":
        return JSON.stringify({ username: "ivan.anchev23" });
      case "GET P/reviewers":
        return JSON.stringify([{ user: { username: "ivan.anchev23" }, state: state.reviewerState }]);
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
export const write = (method: string, endpoint: string, body: object | null = null) => ({ args: ["--method", method, endpoint, ...(body === null ? [] : ["--input", "-"])], body });

/** A failed glab run: GitLab's REST error with `status`, or (`killed`) one the timeout stopped. */
export const failed = (status: number, message: string) => Object.assign(new Error("Command failed"), { code: 1, stdout: JSON.stringify({ message }), stderr: `glab: ${message} (HTTP ${status})\n` });
export const timedOut = () => Object.assign(new Error("Command failed"), { code: null, killed: true, signal: "SIGTERM", stdout: "", stderr: "" });
