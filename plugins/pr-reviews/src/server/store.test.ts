import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import type { GuideRecord, Visit } from "../contract.ts";
import { hunkIdSchema } from "../diff/diff-schema.ts";
import { repoSchema, type Repo } from "../forge/repo.ts";
import type { Guide } from "../guide/guide-schema.ts";
import { openStore, type ReviewRun } from "./store.ts";

const GITHUB = repoSchema.parse("ivan-anchev/bb-plugins");
const GITLAB = repoSchema.parse("gitlab:gitlab.example.com/group/sub/project");

const GUIDE: Guide = {
  overview: { problem: "The key named only GitHub repos.", approach: "Widen it.", behaviour: null },
  steps: [{ title: "The key", explanation: "Two shapes.", forYou: null, hunks: [{ file: "src/forge/repo.ts", hunk: hunkIdSchema.parse("@@ -1,2 +1,3 @@"), collapsed: null }] }],
  hidden: [],
  findings: [],
};

const runOf = (repo: Repo): ReviewRun => ({ key: { repo, number: 23, headSha: "head1" }, threadId: "thr_1", requestedAt: 100 });
const guideOf = (repo: Repo): GuideRecord => ({ key: runOf(repo).key, threadId: "thr_1", model: "claude-opus-5-5", submittedAt: 200, guide: GUIDE });
const visitOf = (repo: Repo): Visit => ({ projectId: "proj_1", repo, number: 23, openedAt: 300 });

function emptyStore() {
  const db = new Database(":memory:");
  return { db, store: openStore({ database: () => db, migrate: (handle, statements) => statements.forEach((statement) => handle.exec(statement)) }) };
}

test("a run, a guide and a visit stored under an owner/name key read back as they were", () => {
  const { db, store } = emptyStore();
  // The rows as earlier releases wrote them.
  db.prepare("INSERT INTO review_runs VALUES (?, ?, ?, ?, ?)").run("ivan-anchev/bb-plugins", 23, "head1", "thr_1", 100);
  db.prepare("INSERT INTO guides VALUES (?, ?, ?, ?, ?, ?, ?)").run("ivan-anchev/bb-plugins", 23, "head1", "thr_1", "claude-opus-5-5", 200, JSON.stringify(GUIDE));
  db.prepare("INSERT INTO visits VALUES (?, ?, ?, ?)").run("ivan-anchev/bb-plugins", 23, "proj_1", 300);

  assert.deepEqual(store.runsFor(GITHUB, [23]), [runOf(GITHUB)]);
  assert.deepEqual(store.guide(runOf(GITHUB).key), guideOf(GITHUB));
  assert.deepEqual(store.visits(), [visitOf(GITHUB)]);
});

test("a run, a guide and a visit under a GitLab key round-trip", () => {
  const { store } = emptyStore();
  store.saveRun(runOf(GITLAB), "");
  store.saveGuide(guideOf(GITLAB));
  store.saveVisit(visitOf(GITLAB));

  assert.deepEqual(store.runForThread("thr_1"), runOf(GITLAB));
  assert.deepEqual(store.runsFor(GITLAB, [23]), [runOf(GITLAB)]);
  assert.deepEqual(store.guide(runOf(GITLAB).key), guideOf(GITLAB));
  assert.deepEqual(store.guideHeadsFor(GITLAB, [23]), [{ key: runOf(GITLAB).key, threadId: "thr_1", submittedAt: 200 }]);
  assert.deepEqual(store.visits(), [visitOf(GITLAB)]);
});
