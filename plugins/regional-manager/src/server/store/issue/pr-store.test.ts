import assert from "node:assert/strict";
import { test } from "node:test";
import { agentIdSchema } from "../../../model/agent/agent.ts";
import type { PrSnapshot } from "../../../model/verdict/pr.ts";
import { failWrites, filedIssue, freshStore, MANAGER, newIssue, startAgent } from "../../testing/test-store.ts";

const pr = (over: Partial<Extract<PrSnapshot, { forge: "github" }>> = {}): PrSnapshot => ({ forge: "github", number: 12, url: "https://github.com/o/r/pull/12", state: "open", draft: false, review: "none", ci: "pending", headSha: "a".repeat(40), failedChecks: [], ...over });

test("a branch's pull request is one snapshot, whichever agent's read finds it, and each meaningful change is announced naming that agent", () => {
  const { store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const a1 = startAgent(store, issueId, "agent-1");
  const a2 = agentIdSchema.parse("a2");

  store.savePrRead(MANAGER, "bb/retries", { issueId, agentId: a1 }, pr(), null, 3_000);
  store.savePrRead(MANAGER, "bb/retries", { issueId, agentId: a2 }, pr(), null, 3_100);
  store.savePrRead(MANAGER, "bb/retries", { issueId, agentId: a2 }, pr({ state: "merged", ci: "pass" }), null, 3_200);

  assert.deepEqual(store.prOfBranch(MANAGER, "bb/retries"), { snapshot: pr({ state: "merged", ci: "pass" }), headSeenAt: 3_000, readAt: 3_200, handoffAtRead: null, unavailable: null, polledAt: 3_200 });
  assert.deepEqual(
    store.unannounced(MANAGER).map(({ event }) => event),
    [
      { kind: "pr", issueId, agentId: a1, pr: pr(), changes: ["opened"] },
      { kind: "pr", issueId, agentId: a2, pr: pr({ state: "merged", ci: "pass" }), changes: ["merged", "ci-passed"] },
    ],
  );
  assert.equal(store.prOfBranch(MANAGER, "bb/other"), null);
});

test("a failed read records why and keeps the snapshot; a read that finds none vouches for nothing and keeps it too", () => {
  const { store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const on = { issueId, agentId: startAgent(store, issueId, "agent-1") };
  store.savePrRead(MANAGER, "bb/retries", on, pr(), null, 3_000);

  store.markPrUnavailable(MANAGER, "bb/retries", { kind: "persistent", reason: "gh is not signed in", forge: "github" }, 3_100);
  assert.deepEqual(store.prOfBranch(MANAGER, "bb/retries"), { snapshot: pr(), headSeenAt: 3_000, readAt: 3_000, handoffAtRead: null, unavailable: { kind: "persistent", reason: "gh is not signed in", forge: "github" }, polledAt: 3_100 });

  store.savePrRead(MANAGER, "bb/retries", on, null, null, 3_200);
  assert.deepEqual(store.prOfBranch(MANAGER, "bb/retries"), { snapshot: pr(), headSeenAt: 3_000, readAt: 3_000, handoffAtRead: null, unavailable: null, polledAt: 3_200 });
});

test("a PR read whose change fails to be told keeps the snapshot as last read, and the same read retried tells it once", () => {
  const { db, store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const on = { issueId, agentId: startAgent(store, issueId, "agent-1") };
  store.savePrRead(MANAGER, "bb/retries", on, pr(), null, 3_000);
  const lastRead = store.prOfBranch(MANAGER, "bb/retries");
  const merged = pr({ state: "merged", ci: "pass" });

  const restore = failWrites(db, "INSERT", "events");
  assert.throws(() => store.savePrRead(MANAGER, "bb/retries", on, merged, null, 3_100), /forced failure/);
  assert.deepEqual(store.prOfBranch(MANAGER, "bb/retries"), lastRead);
  assert.deepEqual(store.unannounced(MANAGER).map(({ event }) => event), [{ kind: "pr", ...on, pr: pr(), changes: ["opened"] }]);

  restore();
  store.savePrRead(MANAGER, "bb/retries", on, merged, null, 3_100);
  assert.deepEqual(store.prOfBranch(MANAGER, "bb/retries"), { snapshot: merged, headSeenAt: 3_000, readAt: 3_100, handoffAtRead: null, unavailable: null, polledAt: 3_100 });
  assert.deepEqual(
    store.unannounced(MANAGER).map(({ event }) => event),
    [
      { kind: "pr", ...on, pr: pr(), changes: ["opened"] },
      { kind: "pr", ...on, pr: merged, changes: ["merged", "ci-passed"] },
    ],
  );
});

test("a GitLab snapshot saved before the unresolved count was kept reads with none known, and its first read after wakes no one for the discussions it had, even once requested changes stop masking them; the next new one does", () => {
  const url = "https://gitlab.corp.test/frontend/station-ws/-/merge_requests/41";
  const mr = (fields: Pick<Extract<PrSnapshot, { forge: "gitlab" }>, "review" | "draft" | "unresolvedDiscussions">): PrSnapshot => ({ forge: "gitlab", number: 41, url, state: "open", ci: "pending", headSha: "a".repeat(40), failedChecks: [], ...fields });
  const cases = [
    { saved: "unresolved-discussions", draft: false, had: 2 },
    { saved: "changes-requested", draft: true, had: 1 },
  ] as const;
  for (const { saved, draft, had } of cases) {
    const { db, store } = freshStore();
    const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
    const on = { issueId, agentId: startAgent(store, issueId, "agent-1") };
    // why raw JSON: the row as a release before the count was kept wrote it, which PrSnapshot can't type.
    const savedBefore = JSON.stringify({ forge: "gitlab", number: 41, url, state: "open", draft: false, review: saved, ci: "pending", headSha: "a".repeat(40), failedChecks: [] });
    db.prepare("INSERT INTO pr_snapshots (coordinator_id, branch, snapshot, head_seen_at, read_at, handoff_at_read, unavailable, polled_at) VALUES (?, ?, ?, 3000, 3000, NULL, NULL, 3000)").run(MANAGER, "bb/retries", savedBefore);

    assert.deepEqual(store.prOfBranch(MANAGER, "bb/retries")?.snapshot, mr({ review: saved, draft: false, unresolvedDiscussions: null }), saved);
    store.savePrRead(MANAGER, "bb/retries", on, mr({ review: "unresolved-discussions", draft, unresolvedDiscussions: had }), null, 3_100);
    assert.deepEqual(store.unannounced(MANAGER), [], `${saved}: discussions it may already have had, no event`);
    const next = mr({ review: "unresolved-discussions", draft, unresolvedDiscussions: had + 1 });
    store.savePrRead(MANAGER, "bb/retries", on, next, null, 3_200);
    assert.deepEqual(store.unannounced(MANAGER).map(({ event }) => event), [{ kind: "pr", ...on, pr: next, changes: ["new-unresolved-discussion"] }], saved);
  }
});
