import assert from "node:assert/strict";
import { test } from "node:test";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { jiraTicketSchema } from "../../../model/issue/jira/jira-ticket.ts";
import { memoryStorage } from "../../testing/memory-storage.ts";
import { MIGRATIONS } from "../migrations.ts";
import { openStore } from "../store.ts";
import { knownCloses, rememberCloses, type IssueEdit } from "./issues-store.ts";
import { EXECUTION, failOnDirtyTree, failOnMustFix, failWrites, filedIssue, freshStore, MANAGER, newIssue, OTHER_MANAGER, startAgent } from "../../testing/test-store.ts";

test("issues are numbered WEB-1, WEB-2… within their regional manager, and read back as filed", () => {
  const { store } = freshStore();
  const first = filedIssue(store, MANAGER, newIssue(), 2_000);
  const second = filedIssue(store, MANAGER, newIssue({ title: "Log retries", brief: null, doneCriteria: [], verifier: EXECUTION, rest: "backlog" }), 2_100);
  const elsewhere = filedIssue(store, OTHER_MANAGER, newIssue(), 2_200);

  assert.deepEqual([first.id, second.id, elsewhere.id], ["WEB-1", "WEB-2", "WEB-1"]);
  assert.deepEqual(store.issues(MANAGER), [first, second]);
  assert.deepEqual(store.issue(MANAGER, second.id), { ...newIssue({ title: "Log retries", brief: null, doneCriteria: [], verifier: EXECUTION, rest: "backlog" }), id: "WEB-2", coordinatorId: MANAGER, closed: null, createdAt: 2_100 });
  assert.equal(store.issue(MANAGER, issueIdSchema.parse("WEB-3")), null);
});

test("an issue id is never reused: one filed after a gap is numbered after the highest", () => {
  const { db, store } = freshStore();
  for (const at of [2_000, 2_100, 2_200]) filedIssue(store, MANAGER, newIssue(), at);
  // why a raw delete: the store never deletes an issue, but whatever does must not free its id.
  db.prepare("DELETE FROM issues WHERE id = 'WEB-1'").run();
  assert.equal(filedIssue(store, MANAGER, newIssue(), 2_300).id, "WEB-4");
});

test("an edit changes only the fields it names; an issue the manager doesn't have is refused", () => {
  const { store } = freshStore();
  const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
  const edited = store.updateIssue(MANAGER, filed.id, { brief: "Retry with jitter.", verifier: EXECUTION }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  assert.deepEqual(edited, { issue: { ...filed, brief: "Retry with jitter.", verifier: EXECUTION }, accepted: null });
  assert.deepEqual(store.issue(MANAGER, filed.id), { ...filed, brief: "Retry with jitter.", verifier: EXECUTION });

  assert.deepEqual(store.updateIssue(MANAGER, filed.id, { verifier: null, closed: { as: "canceled", at: 3_000 } }, { requireUnheld: false, closes: new Map(), at: 3_000 }), { issue: { ...filed, brief: "Retry with jitter.", closed: { as: "canceled", at: 3_000 } }, accepted: null });
  assert.deepEqual(store.updateIssue(MANAGER, issueIdSchema.parse("WEB-9"), { title: "Nope" }, { requireUnheld: false, closes: new Map(), at: 3_000 }), { refused: "You have no issue WEB-9." });
});

test("an edit that needs the issue unheld is refused while an agent holds it, and applies once the agent ended", () => {
  const { store } = freshStore();
  const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
  const agentId = startAgent(store, filed.id, "agent-1");

  assert.deepEqual(store.updateIssue(MANAGER, filed.id, { rest: "backlog" }, { requireUnheld: true, closes: new Map(), at: 3_000 }), { refused: "An agent holds WEB-1. Stop it with agent_stop first." });
  assert.equal(store.issue(MANAGER, filed.id)?.rest, "todo");
  store.updateIssue(MANAGER, filed.id, { title: "Retries, with jitter" }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  assert.equal(store.issue(MANAGER, filed.id)?.title, "Retries, with jitter", "an edit that may happen while held does");

  store.endAgent({ coordinatorId: MANAGER, id: agentId, issueId: filed.id }, "stopped", null, false, 3_000);
  assert.deepEqual(store.updateIssue(MANAGER, filed.id, { rest: "backlog" }, { requireUnheld: true, closes: new Map(), at: 3_000 }), { issue: { ...filed, title: "Retries, with jitter", rest: "backlog" }, accepted: null });
});

test("an issue's dependencies are stored in the order added, changed by what is added and removed, and read back with it", () => {
  const { db, store } = freshStore();
  const [i1, i2, i3] = [1, 2, 3].map(() => filedIssue(store, MANAGER, newIssue(), 2_000).id);
  const filed = filedIssue(store, MANAGER, newIssue({ dependsOn: [i3, i1, i3] }), 2_100);
  assert.deepEqual(store.issue(MANAGER, filed.id)?.dependsOn, [i3, i1]);

  const edited = store.updateIssue(MANAGER, filed.id, { dependsOn: { add: [i2, i1], remove: [i3] } }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  assert.deepEqual("issue" in edited && edited.issue.dependsOn, [i1, i2]);
  assert.deepEqual(store.issue(MANAGER, filed.id)?.dependsOn, [i1, i2]);
  assert.deepEqual(store.issue(MANAGER, i1)?.dependsOn, []);

  // why the close known: a kept relation that moves keeps what the manager was told of it.
  rememberCloses(() => db, MANAGER, new Map([[filed.id, new Map([[i1, "merged #41"]])]]));
  const moved = store.updateIssue(MANAGER, filed.id, { dependsOn: { add: [i1], remove: [i1] } }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  assert.deepEqual("issue" in moved && moved.issue.dependsOn, [i2, i1]);
  assert.deepEqual(store.issue(MANAGER, filed.id)?.dependsOn, [i2, i1]);
  assert.deepEqual(knownCloses(() => db, MANAGER).get(filed.id), new Map([[i2, null], [i1, "merged #41"]]));
});

test("a dependency on no issue files nothing, and one that closes a cycle changes nothing of its edit", () => {
  const { store } = freshStore();
  const i1 = filedIssue(store, MANAGER, newIssue(), 2_000);
  const i2 = filedIssue(store, MANAGER, newIssue({ dependsOn: [i1.id] }), 2_100);
  const before = store.issues(MANAGER);

  assert.deepEqual(store.insertIssue(MANAGER, newIssue({ dependsOn: [issueIdSchema.parse("WEB-7")] }), new Map(), 2_300), { refused: "WEB-3 can't depend on WEB-7: there is no issue WEB-7." });
  assert.deepEqual(store.updateIssue(MANAGER, i1.id, { title: "Retry budget", dependsOn: { add: [i2.id], remove: [] } }, { requireUnheld: false, closes: new Map(), at: 3_000 }), {
    refused: "WEB-1 can't depend on WEB-2: that would close a cycle, WEB-1 → WEB-2 → WEB-1.",
  });
  assert.deepEqual(store.issues(MANAGER), before);
});

test("a dependency that fails to be written takes the issue's filing, or the rest of its edit (its parent too), back with it", () => {
  const { db, store } = freshStore();
  const i1 = filedIssue(store, MANAGER, newIssue(), 2_000);
  const i2 = filedIssue(store, MANAGER, newIssue({ dependsOn: [i1.id] }), 2_100);
  const i3 = filedIssue(store, MANAGER, newIssue(), 2_150);
  const allow = failWrites(db, "INSERT", "issue_relations");
  assert.throws(() => store.insertIssue(MANAGER, newIssue({ parentId: i3.id, dependsOn: [i1.id] }), new Map(), 2_200), /forced failure/);
  assert.throws(() => store.updateIssue(MANAGER, i2.id, { title: "Dead letters", parentId: i1.id, dependsOn: { add: [i3.id], remove: [i1.id] } }, { requireUnheld: false, closes: new Map(), at: 3_000 }), /forced failure/);
  assert.deepEqual(store.issues(MANAGER), [i1, i2, i3]);

  allow();
  assert.equal(filedIssue(store, MANAGER, newIssue({ dependsOn: [i1.id] }), 2_200).id, "WEB-4");
});

test("an edit logs what it changed of the plan, in a fixed order, at the time given; one that changes nothing logs nothing", () => {
  const { store } = freshStore();
  const dependency = filedIssue(store, MANAGER, newIssue(), 2_000).id;
  const parent = filedIssue(store, MANAGER, newIssue({ kind: "build" }), 2_000).id;
  const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
  const edit = (change: IssueEdit, at: number) => {
    const applied = store.updateIssue(MANAGER, filed.id, change, { requireUnheld: false, closes: new Map(), at });
    assert.ok("issue" in applied, JSON.stringify(applied));
    return store.logOf(MANAGER, filed.id).filter((row) => row.at === at).map(({ event }) => event);
  };

  assert.deepEqual(store.logOf(MANAGER, filed.id), [], "filing logs nothing: the issue's own time says when");
  assert.deepEqual(edit({ title: "Retries, capped", dependsOn: { add: [dependency], remove: [] } }, 3_000), [
    { kind: "edited", fields: ["title"] },
    { kind: "dependency-added", on: dependency },
  ]);
  assert.deepEqual(edit({ closed: { as: "canceled", at: 3_100 } }, 3_100), [{ kind: "closed", as: "canceled" }]);
  assert.deepEqual(edit({ closed: null }, 3_200), [{ kind: "reopened" }]);
  assert.deepEqual(edit({ parentId: parent }, 3_300), [{ kind: "parent-set", parentId: parent }]);
  assert.deepEqual(edit({ rest: "backlog" }, 3_400), [{ kind: "rested", rest: "backlog" }]);
  assert.deepEqual(edit({ parentId: null, dependsOn: { add: [], remove: [dependency] }, doneCriteria: ["npm test passes", "lint is clean"], brief: "Cap the backoff." }, 3_500), [
    { kind: "edited", fields: ["brief", "criteria"] },
    { kind: "parent-set", parentId: null },
    { kind: "dependency-removed", on: dependency },
  ]);
  assert.deepEqual(edit({ title: "Retries, capped", rest: "backlog", dependsOn: { add: [], remove: [] } }, 3_600), [], "the same values again");
  assert.deepEqual(edit({ verifier: EXECUTION, reviewer: EXECUTION }, 3_700), [{ kind: "edited", fields: ["verifier", "reviewer"] }]);
  assert.deepEqual(edit({ reviewer: null }, 3_800), [{ kind: "edited", fields: ["reviewer"] }]);
  assert.equal(store.logOf(MANAGER, filed.id).length, 11);
});

test("an edit whose log fails to be written takes the edit back with it, its reviewer included, and the same edit then applies and is logged", () => {
  const { db, store } = freshStore();
  const dependency = filedIssue(store, MANAGER, newIssue(), 2_000).id;
  const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
  const edit: IssueEdit = { title: "Retries, capped", reviewer: EXECUTION, dependsOn: { add: [dependency], remove: [] } };
  const restore = failWrites(db, "INSERT", "issue_log");
  assert.throws(() => store.updateIssue(MANAGER, filed.id, edit, { requireUnheld: false, closes: new Map(), at: 3_000 }), /forced failure/);
  assert.deepEqual(store.issue(MANAGER, filed.id), filed, "its title, reviewer and dependencies as they were");
  assert.deepEqual(store.logOf(MANAGER, filed.id), []);

  restore();
  assert.deepEqual(store.updateIssue(MANAGER, filed.id, edit, { requireUnheld: false, closes: new Map(), at: 3_100 }), { issue: { ...filed, title: "Retries, capped", reviewer: EXECUTION, dependsOn: [dependency] }, accepted: null });
  assert.deepEqual(store.issue(MANAGER, filed.id)?.reviewer, EXECUTION, "the reviewer stored");
  assert.deepEqual(store.logOf(MANAGER, filed.id), [
    { at: 3_100, event: { kind: "edited", fields: ["title", "reviewer"] } },
    { at: 3_100, event: { kind: "dependency-added", on: dependency } },
  ]);
});

test("a rewording whose log row fails to be written takes the criteria's edit back with it, and the same edit then applies, logging the edit and the rewording", () => {
  const { db, store } = freshStore();
  const filed = filedIssue(store, MANAGER, newIssue({ doneCriteria: ["Retries back off", "npm test passes"] }), 2_000);
  const edit: IssueEdit = { doneCriteria: ["Retries back off, capped at 60s", "npm test passes"], reworded: [{ was: 1, now: 1 }] };
  const restore = failWrites(db, "INSERT", "issue_log", "json_extract(NEW.event, '$.kind') = 'reworded'");
  assert.throws(() => store.updateIssue(MANAGER, filed.id, edit, { requireUnheld: false, closes: new Map(), at: 3_000 }), /forced failure/);
  assert.deepEqual(store.issue(MANAGER, filed.id)?.doneCriteria, ["Retries back off", "npm test passes"], "its criteria as they were");
  assert.deepEqual(store.logOf(MANAGER, filed.id), [], "nor the edit's own row");

  restore();
  assert.ok(!("refused" in store.updateIssue(MANAGER, filed.id, edit, { requireUnheld: false, closes: new Map(), at: 3_100 })));
  assert.deepEqual(store.logOf(MANAGER, filed.id), [
    { at: 3_100, event: { kind: "edited", fields: ["criteria"] } },
    { at: 3_100, event: { kind: "reworded", was: "Retries back off", now: "Retries back off, capped at 60s" } },
  ]);
});

test("an accept whose follow-up fails to be filed takes its stamp, its decision and its log back with it, and the same accept then files one follow-up", () => {
  const { db, store } = freshStore();
  const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
  const failed = failOnMustFix(store, filed.id, startAgent(store, filed.id, "agent-1"), 1, 2_500);
  const accept: IssueEdit = { decision: { text: "Criteria all pass; the cap is polish.", at: 3_000 }, accept: failed.id };
  const restore = failWrites(db, "INSERT", "issues");
  assert.throws(() => store.updateIssue(MANAGER, filed.id, accept, { requireUnheld: false, closes: new Map(), at: 3_000 }), /forced failure/);
  assert.equal(store.check(failed.id)?.acceptedAt, null, "its stamp undone");
  assert.deepEqual(store.recordedDecisions(MANAGER, filed.id), [], "its decision undone");
  assert.deepEqual(store.logOf(MANAGER, filed.id), [], "its log undone");
  assert.deepEqual(store.issues(MANAGER).map(({ id }) => id), [filed.id]);

  restore();
  assert.deepEqual(store.updateIssue(MANAGER, filed.id, { ...accept, decision: { text: "Criteria all pass; the cap is polish.", at: 3_100 } }, { requireUnheld: false, closes: new Map(), at: 3_100 }), { issue: filed, accepted: { followUpId: "WEB-2" } });
  const followUp = issueIdSchema.parse("WEB-2");
  const stamped = store.check(failed.id);
  assert.deepEqual([stamped?.acceptedAt, stamped?.followUpId], [3_100, followUp]);
  assert.deepEqual(store.recordedDecisions(MANAGER, filed.id), [{ kind: "recorded", text: "Criteria all pass; the cap is polish.", at: 3_100 }]);
  assert.deepEqual(store.logOf(MANAGER, filed.id), [{ at: 3_100, event: { kind: "accepted" } }]);
  assert.deepEqual(store.issues(MANAGER).map(({ id, dependsOn }) => [id, dependsOn]), [[filed.id, []], [followUp, [filed.id]]], "one follow-up, depending on its origin");
  assert.match(store.issue(MANAGER, followUp)?.brief ?? "", /`src\/retry\.ts:10` \(must-fix\): The backoff never caps\./);
});

test("an accept whose decision or stamp fails to be written takes every other write back with it, and a retry of the same update leaves one decision, one accept and one follow-up", () => {
  const writes: [string, "INSERT" | "UPDATE", string][] = [["decision", "INSERT", "issue_decisions"], ["stamp", "UPDATE", "checks"]];
  for (const [what, op, table] of writes) {
    const { db, store } = freshStore();
    const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
    const failed = failOnMustFix(store, filed.id, startAgent(store, filed.id, "agent-1"), 1, 2_500);
    const accept: IssueEdit = { decision: { text: "The user chose Accept as is (d1).", at: 3_000 }, accept: failed.id };
    const restore = failWrites(db, op, table);
    assert.throws(() => store.updateIssue(MANAGER, filed.id, accept, { requireUnheld: false, closes: new Map(), at: 3_000 }), /forced failure/, what);
    assert.deepEqual([store.check(failed.id)?.acceptedAt, store.check(failed.id)?.followUpId], [null, null], `${what}: no stamp, no follow-up named`);
    assert.deepEqual(store.recordedDecisions(MANAGER, filed.id), [], `${what}: no decision`);
    assert.deepEqual(store.logOf(MANAGER, filed.id), [], `${what}: no log`);
    assert.deepEqual(store.issues(MANAGER).map(({ id }) => id), [filed.id], `${what}: no follow-up filed`);

    restore();
    assert.deepEqual(store.updateIssue(MANAGER, filed.id, accept, { requireUnheld: false, closes: new Map(), at: 3_000 }), { issue: filed, accepted: { followUpId: "WEB-2" } }, `${what}: the retry goes through`);
    assert.deepEqual(store.recordedDecisions(MANAGER, filed.id).length, 1, `${what}: one decision`);
    assert.deepEqual(store.logOf(MANAGER, filed.id), [{ at: 3_000, event: { kind: "accepted" } }], `${what}: one accept`);
    assert.deepEqual(store.issues(MANAGER).map(({ id }) => id), [filed.id, "WEB-2"], `${what}: one follow-up`);
  }
});

test("an accept that leaves nothing open to file, a failure on its checkout with only a nit, files no follow-up and doesn't throw; a retry after a failed write leaves one decision and one accept", () => {
  const { db, store } = freshStore();
  const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
  const failed = failOnDirtyTree(store, filed.id, startAgent(store, filed.id, "agent-1"), 1, 2_500);
  const accept: IssueEdit = { decision: { text: "No more rounds: the scratch file is harmless.", at: 3_000 }, accept: failed.id };
  const restore = failWrites(db, "INSERT", "issue_log");
  assert.throws(() => store.updateIssue(MANAGER, filed.id, accept, { requireUnheld: false, closes: new Map(), at: 3_000 }), /forced failure/);
  assert.deepEqual([store.check(failed.id)?.acceptedAt, store.recordedDecisions(MANAGER, filed.id)], [null, []], "neither stamp nor decision survived");

  restore();
  assert.deepEqual(store.updateIssue(MANAGER, filed.id, accept, { requireUnheld: false, closes: new Map(), at: 3_000 }), { issue: filed, accepted: { followUpId: null } });
  assert.deepEqual([store.check(failed.id)?.acceptedAt, store.check(failed.id)?.followUpId], [3_000, null], "accepted, naming no follow-up");
  assert.equal(store.recordedDecisions(MANAGER, filed.id).length, 1);
  assert.deepEqual(store.logOf(MANAGER, filed.id), [{ at: 3_000, event: { kind: "accepted" } }]);
  assert.deepEqual(store.issues(MANAGER).map(({ id }) => id), [filed.id], "no follow-up filed");
});

const TICKET = jiraTicketSchema.parse({ key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" });

test("an issue filed before the Jira column reads no ticket once it is added; a ticket filed or set survives a re-read, and null clears it", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.indexOf("ALTER TABLE issues ADD COLUMN jira TEXT")));
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at, issue_key) VALUES (?, 'ticket-1', 'prj_1', 1, 1000, 'WEB')").run(MANAGER);
  db.prepare("INSERT INTO issues (coordinator_id, id, kind, title, description, done_criteria, rest, created_at) VALUES (?, 'WEB-1', 'build', 'Retries', 'Lost deliveries.', '[\"npm test passes\"]', 'todo', 1000)").run(MANAGER);

  const store = openStore(storage);
  const existing = store.issue(MANAGER, issueIdSchema.parse("WEB-1")) ?? assert.fail("no WEB-1");
  assert.equal(existing.jira, null, "an existing issue has no ticket");

  const filed = filedIssue(store, MANAGER, newIssue({ jira: TICKET }), 2_000);
  assert.deepEqual(openStore(storage).issue(MANAGER, filed.id)?.jira, TICKET, "a filed ticket survives a re-read");
  store.updateIssue(MANAGER, existing.id, { jira: TICKET }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  assert.deepEqual(openStore(storage).issue(MANAGER, existing.id)?.jira, TICKET, "a ticket set later survives a re-read");
  store.updateIssue(MANAGER, existing.id, { jira: null }, { requireUnheld: false, closes: new Map(), at: 3_100 });
  assert.equal(openStore(storage).issue(MANAGER, existing.id)?.jira, null, "null clears it");
});

test("a stored Jira ticket that doesn't parse reads as none, and the issue still reads", () => {
  const { db, store } = freshStore();
  const filed = filedIssue(store, MANAGER, newIssue({ jira: TICKET }), 2_000);
  for (const malformed of ["{not json", JSON.stringify({ key: "abc-1", url: "https://acme.atlassian.net/browse/abc-1" }), JSON.stringify({ key: "ABC-1234", url: "http://acme.atlassian.net/browse/ABC-1234" }), JSON.stringify({ key: "ABC-1234", url: "https:acme.atlassian.net/browse/ABC-1234" }), "42"]) {
    db.prepare("UPDATE issues SET jira = ? WHERE id = ?").run(malformed, filed.id);
    assert.deepEqual(store.issue(MANAGER, filed.id), { ...filed, jira: null }, malformed);
  }
});
