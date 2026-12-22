import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { handoffIdSchema, type NewHandoff } from "../../model/agent/handoff.ts";
import type { Copied } from "../../model/attachment.ts";
import { noteIdSchema, type NoteId } from "../../model/chat/note.ts";
import { issueKeyOf, issueKeySchema } from "../../model/issue/key/issue-key.ts";
import { checkIdSchema } from "../../model/verdict/check.ts";
import { issueViews } from "../../model/issue/status.ts";
import { issueIdSchema } from "../../model/issue/issue.ts";
import { memoryFileSchema } from "../../model/memory-file.ts";
import type { Avatar } from "../../model/profile/avatar.ts";
import type { NewProfile } from "../../model/profile/profile.ts";
import { coordinatorIdSchema } from "../../model/role.ts";
import type { StartChoices } from "../../contract.ts";
import { memoryStorage } from "../testing/memory-storage.ts";
import { newThreadRequest } from "../testing/helpers.ts";
import type { Chat } from "./chat/chat-store.ts";
import type { NewAgent } from "./issue/agents-store.ts";
import { MIGRATIONS } from "./migrations.ts";
import { openStore, type Store } from "./store.ts";
import { AVATAR, EXECUTION, failWrites, filedIssue, freshStore, MANAGER, newIssue, OTHER_MANAGER, passWithShouldFix, startAgent } from "../testing/test-store.ts";

test("a fresh database holds the design's tables and indexes, and nothing else", () => {
  const { db } = freshStore();
  const names = (type: string) =>
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all(type)
      .map((row) => z.object({ name: z.string() }).parse(row).name);
  assert.deepEqual(names("table"), ["agents", "attachment_files", "chat_notes", "chat_replies", "checks", "comments", "coordinators", "decisions", "doorbells", "events", "fact_writes", "handoffs", "issue_decisions", "issue_log", "issue_relations", "issue_writes", "issues", "memory_revisions", "pr_snapshots", "reminders", "roles"]);
  const facts = ["agents", "checks", "decisions", "handoffs", "issue_relations", "issues", "pr_snapshots"];
  const feeds = ["agents_issue_id", "checks_issue_id", "comments_issue_id", "handoffs_issue_id", "issue_decisions_issue_id", "issue_log_issue_id", "issue_relations_depends_on", "issue_relations_issue_id", "issues_id"];
  const writes = (tables: string[]) => tables.flatMap((table) => ["deleted", "inserted", "updated"].map((write) => `${table}_${write}`));
  assert.deepEqual(
    names("trigger"),
    [...writes(facts), "roles_bound", ...writes(feeds), "decisions_issue_inserted", "decisions_issue_updated", "events_issue_inserted", "roles_issue_bound"].sort(),
  );
  assert.deepEqual(names("index"), [
    "agents_holding",
    "chat_notes_of_decision",
    "chat_notes_of_message",
    "checks_of_issue",
    "checks_open",
    "checks_unsettled",
    "comments_by_submission",
    "comments_of_issue",
    "coordinators_chat_ticket",
    "decisions_of_coordinator",
    "events_of_issue",
    "events_own_tree",
    "events_unread",
    "handoffs_of_agent",
    "handoffs_of_issue",
    "issue_decisions_of_issue",
    "issue_log_of_issue",
    "issue_log_statuses",
    "issue_relations_blocks",
    "issues_of_parent",
    "reminders_due",
    "reminders_of_coordinator",
  ]);
});

test("a store opened again, as after a reload, keeps what was stored", () => {
  const { storage, store } = freshStore();
  const filed = filedIssue(store, MANAGER, newIssue(), 2_000);
  assert.deepEqual(openStore(storage).issue(MANAGER, filed.id), filed);
});

const lookKey = ({ shape, hue }: Avatar) => `${shape}/${hue}`;

for (const [unreadable, stored] of [
  ["text that isn't JSON", "{not json"],
  ["a kind a later release stored", JSON.stringify({ kind: "image", url: "https://example.com/a.png" })],
] as const) {
  test(`managers created with an auto avatar next to one whose avatar is ${unreadable} never take the look it is drawn with`, () => {
    const { db, storage } = memoryStorage();
    const store = openStore(storage);
    // why MANAGER for the unreadable one: the look it is drawn with is then fixed (bunny in brown). The others store blobs, whose looks don't depend on their ids.
    const insert = (n: number, avatar: NewProfile["avatar"], id = coordinatorIdSchema.parse(randomUUID())) => store.insertCoordinator({ id, ticket: `ticket-${n}`, name: `Manager ${n}`, description: null, avatar, createdAt: 1_000 + n });
    insert(0, AVATAR, MANAGER);
    db.prepare("UPDATE coordinators SET avatar = ?").run(stored);

    // why 230: with the unreadable one's, every look is then taken once, so one auto pick on its look would repeat it.
    for (let n = 1; n <= 230; n++) insert(n, { kind: "auto" });

    assert.equal(new Set(store.notStarted().map(({ avatar }) => lookKey(avatar))).size, 231);
  });
}

test("an avatar this release can't draw, as a kind a later one stored or text that isn't JSON, reads as the look its id seeds, stays stored, and the list still reads", () => {
  const { db, storage } = freshStore();
  const later = JSON.stringify({ kind: "image", url: "https://example.com/a.png" });
  db.prepare("UPDATE coordinators SET avatar = ? WHERE id = ?").run(later, MANAGER);
  db.prepare("UPDATE coordinators SET avatar = ? WHERE id = ?").run("{not json", OTHER_MANAGER);

  const store = openStore(storage);

  const drawn = new Map(store.coordinators().map(({ id, avatar }) => [id, avatar]));
  // why these: the looks MANAGER's and OTHER_MANAGER's ids seed.
  assert.deepEqual(drawn, new Map([[MANAGER, { kind: "blob", shape: "bunny", hue: "brown", expression: "neutral" }], [OTHER_MANAGER, { kind: "blob", shape: "heart", hue: "blue", expression: "neutral" }]]));
  const stored = db.prepare("SELECT avatar FROM coordinators ORDER BY created_at, rowid").all().map((row) => z.object({ avatar: z.string() }).parse(row).avatar);
  assert.deepEqual(stored, [later, "{not json"]);
});

const SCOUT = { name: "Scout", description: null, avatar: AVATAR };

test("a ticket binds once: a second bind, to the same or another thread, changes nothing", () => {
  const store = openStore(memoryStorage().storage);
  store.insertCoordinator({ id: MANAGER, ticket: "ticket-1", ...SCOUT, createdAt: 1_000 });
  assert.deepEqual(store.bindTicket("ticket-1", "thr_a", 1_000), { kind: "coordinator", coordinatorId: MANAGER });
  assert.equal(store.bindTicket("ticket-1", "thr_a", 1_000), null);
  assert.equal(store.bindTicket("ticket-1", "thr_b", 1_000), null);
  assert.deepEqual(store.roleOfThread("thr_a"), { kind: "coordinator", coordinatorId: MANAGER });
  assert.equal(store.roleOfThread("thr_b"), null);
});

test("a regional manager is created not started, with its name and no project; it is listed as started once its thread is bound, and its unbound ticket configures only while unbound", () => {
  const store = openStore(memoryStorage().storage);
  store.insertCoordinator({ id: MANAGER, ticket: "ticket-1", ...SCOUT, createdAt: 1_000 });
  assert.deepEqual(store.coordinators(), []);
  assert.equal(store.coordinator(MANAGER), null);
  assert.deepEqual(store.notStarted(), [{ id: MANAGER, ...SCOUT }]);
  assert.deepEqual(store.startOf(MANAGER), { kind: "not-started", ticket: "ticket-1", name: "Scout" });
  assert.equal(store.roleFor("thr_a", "ticket-1")?.kind, "coordinator");

  store.startsOn(MANAGER, "prj_1", issueKeyOf("Webhooks"));
  store.bindTicket("ticket-1", "thr_a", 1_000);
  assert.deepEqual(store.notStarted(), []);
  assert.deepEqual(store.startOf(MANAGER), { kind: "started", threadId: "thr_a" });
  assert.deepEqual(store.coordinators(), [{ id: MANAGER, threadId: "thr_a", workThreadId: "thr_a", projectId: "prj_1", description: null, avatar: AVATAR }]);
  assert.equal(store.roleFor("thr_b", "ticket-1"), null);
});

const WEB_1 = issueIdSchema.parse("WEB-1");

test("removing a regional manager removes everything it owns, and nothing of another's; a removal that fails part way removes nothing, and the same removal then succeeds", () => {
  const { db, store } = freshStore();
  for (const manager of [MANAGER, OTHER_MANAGER]) {
    const { id } = filedIssue(store, manager, newIssue(), 2_000);
    const agentId = startAgent(store, id, `agent-of-${manager}`, manager);
    store.insertHandoff(
      { id: handoffIdSchema.parse(randomUUID()), coordinatorId: manager, issueId: id, agentId, at: 3_000, turnSeq: 1, status: "blocked", summary: "Stuck", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] },
      { kind: "unread", reason: "unused" },
      null,
    );
    store.insertDecision(manager, { question: "Which queue?", context: null, details: null, options: [], recommended: null, issueId: id }, [], 3_000);
    store.insertReminder(manager, { note: "Look again", dueAt: 9_000, everyMs: null });
    store.memoryRevision(manager, memoryFileSchema.parse("MEMORY.md"), "v1");
    store.savePrRead(manager, "bb/retries", { issueId: id, agentId }, null, null, 3_000);
    filedIssue(store, manager, { ...newIssue(), dependsOn: [id] }, 3_000);
    store.recordUnblocked(manager, issueViews(store.issues(manager).map((issue) => ({ issue, holder: null, ended: null, accepted: null, pr: null, openDecisions: [], finalCheck: null, verifierAsks: false }))), 3_000);
    store.updateIssue(manager, id, { title: "Retries, with jitter" }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  }

  // why the issues: they are deleted after their log, so the failure comes once the log is gone.
  const restore = failWrites(db, "DELETE", "issues");
  assert.throws(() => store.removeCoordinator(MANAGER), /forced failure/);
  assert.equal(store.issues(MANAGER).length, 2, "its issues stay");
  assert.deepEqual(store.logOf(MANAGER, WEB_1), [{ at: 3_000, event: { kind: "edited", fields: ["title"] } }], "and their log with them");
  assert.equal(store.agents(MANAGER).length, 1);
  assert.equal(store.decisions(MANAGER).length, 1);
  assert.equal(store.roleOfThread("thr_manager_1")?.kind, "coordinator");

  restore();
  store.removeCoordinator(MANAGER);

  assert.equal(store.startOf(MANAGER), null);
  assert.deepEqual(store.issues(MANAGER), []);
  assert.deepEqual(store.agents(MANAGER), []);
  assert.deepEqual(store.decisions(MANAGER), []);
  assert.deepEqual(store.reminders(MANAGER), []);
  assert.equal(store.roleOfThread("thr_manager_1"), null);
  assert.equal(store.roleOfThread(`thr_agent-of-${MANAGER}`), null);
  assert.equal(store.prOfBranch(MANAGER, "bb/retries"), null);
  assert.deepEqual(store.logOf(MANAGER, WEB_1), []);
  assert.deepEqual(store.coordinatorsToRing(), [OTHER_MANAGER]);

  assert.equal(store.issues(OTHER_MANAGER).length, 2);
  assert.equal(store.agents(OTHER_MANAGER).length, 1);
  assert.equal(store.decisions(OTHER_MANAGER).length, 1);
  assert.deepEqual(store.logOf(OTHER_MANAGER, WEB_1), [{ at: 3_000, event: { kind: "edited", fields: ["title"] } }]);
  assert.equal(store.roleOfThread("thr_manager_2")?.kind, "coordinator");
  assert.deepEqual([store.factWrites(MANAGER), store.factWrites(OTHER_MANAGER) > 0], [0, true]);
  assert.deepEqual([store.issueWrites(MANAGER).size, store.issueWrites(OTHER_MANAGER).size], [0, 2]);
});

test("removing a regional manager whose issue passed with a follow-up removes the origin, its follow-up and the check naming it, and nothing of another's", () => {
  const { db, store } = freshStore();
  for (const manager of [MANAGER, OTHER_MANAGER]) {
    const { id } = filedIssue(store, manager, newIssue(), 2_000);
    passWithShouldFix(store, id, startAgent(store, id, `agent-of-${manager}`, manager), 1, 3_000, manager);
  }
  assert.deepEqual(store.issues(MANAGER).map(({ id, dependsOn }) => [id, dependsOn]), [[WEB_1, []], ["WEB-2", [WEB_1]]], "the pass filed a follow-up");

  store.removeCoordinator(MANAGER);

  assert.equal(store.startOf(MANAGER), null);
  assert.deepEqual(store.issues(MANAGER), []);
  assert.deepEqual(db.prepare("SELECT follow_up_id AS followUpId FROM checks WHERE coordinator_id = ?").all(MANAGER), []);
  assert.deepEqual(db.prepare("SELECT issue_id AS issueId FROM issue_relations WHERE coordinator_id = ?").all(MANAGER), []);
  assert.deepEqual(store.issues(OTHER_MANAGER).map(({ id }) => id), [WEB_1, "WEB-2"]);
  assert.deepEqual(db.prepare("SELECT follow_up_id AS followUpId FROM checks WHERE coordinator_id = ?").all(OTHER_MANAGER), [{ followUpId: "WEB-2" }]);
});

test("every write to what an issue's view is read from counts for its regional manager as it commits; a write rolled back, another manager's, and one the views never read count nothing", () => {
  const { db, store } = freshStore();
  const at = () => store.factWrites(MANAGER);
  const counted = <T>(what: string, write: () => T): T => {
    const before = at();
    const result = write();
    assert.ok(at() > before, `${what} counts`);
    return result;
  };
  const uncounted = (what: string, write: () => unknown): void => {
    const before = at();
    write();
    assert.equal(at(), before, `${what} counts nothing`);
  };
  const unheld = { requireUnheld: false, closes: new Map(), at: 3_000 };

  const i1 = counted("an issue filed", () => filedIssue(store, MANAGER, newIssue(), 2_000).id);
  const i2 = counted("an issue filed with a dependency", () => filedIssue(store, MANAGER, newIssue({ dependsOn: [i1] }), 2_000).id);
  counted("an issue edited", () => store.updateIssue(MANAGER, i1, { title: "Retries, with jitter" }, unheld));
  counted("a dependency removed", () => store.updateIssue(MANAGER, i2, { dependsOn: { add: [], remove: [i1] } }, unheld));
  const next: NewAgent = { coordinatorId: MANAGER, issueId: i1, ticket: "agent-1", placement: { kind: "worktree" }, base: { kind: "default" }, checkout: { environmentId: null, branch: null, head: null }, execution: EXECUTION, at: 2_000 };
  const agentId = counted("an agent started", () => store.insertAgent(next)) ?? assert.fail("no agent");
  counted("its thread bound", () => store.bindTicket("agent-1", "thr_agent-1", 1_000));
  const report = { summary: "Retries land", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };
  const done: Copied<NewHandoff> = { id: handoffIdSchema.parse(randomUUID()), coordinatorId: MANAGER, issueId: i1, agentId, at: 3_000, turnSeq: 1, ...report, status: "done", delivery: { kind: "commit", headSha: "a".repeat(40), prUrl: null } };
  counted("a done handoff", () => store.insertHandoff(done, { kind: "unread", reason: "unused" }, null));
  counted("a pull request read", () => store.savePrRead(MANAGER, "bb/retries", { issueId: i1, agentId }, null, null, 3_000));
  const decision = counted("a decision asked", () => store.insertDecision(MANAGER, { question: "Which queue?", context: null, details: null, options: [], recommended: null, issueId: i1 }, [], 3_000));
  counted("a decision answered", () => store.settleDecision(MANAGER, decision.id, { kind: "answered", text: "SQS", source: { kind: "feed" }, at: 3_100 }));
  counted("the agent ended", () => store.endAgent({ coordinatorId: MANAGER, id: agentId, issueId: i1 }, "stopped", null, false, 4_000));

  const allow = failWrites(db, "INSERT", "issue_relations");
  uncounted("a write rolled back", () => assert.throws(() => store.updateIssue(MANAGER, i2, { title: "Dead letters", dependsOn: { add: [i1], remove: [] } }, unheld), /forced failure/));
  allow();
  uncounted("another manager's issue", () => filedIssue(store, OTHER_MANAGER, newIssue(), 5_000));
  uncounted("a reminder", () => store.insertReminder(MANAGER, { note: "Look again", dueAt: 9_000, everyMs: null }));
  uncounted("a memory revision", () => store.memoryRevision(MANAGER, memoryFileSchema.parse("MEMORY.md"), "v1"));
});

/** a1 holding WEB-1 with a done handoff whose check runs in `thr_verifier`, and a2 as a handover would insert it. */
function handingOver() {
  const { db, store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const holder = { coordinatorId: MANAGER, id: startAgent(store, issueId, "agent-1"), issueId };
  const handoffId = handoffIdSchema.parse(randomUUID());
  const report = { summary: "Retries land", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };
  const done: Copied<NewHandoff> = { id: handoffId, coordinatorId: MANAGER, issueId, agentId: holder.id, at: 3_000, turnSeq: 1, ...report, status: "done", delivery: { kind: "commit", headSha: "a".repeat(40), prUrl: null } };
  const check = store.insertHandoff(done, { kind: "read", branch: null, checkout: { headSha: "a".repeat(40), changedFiles: [], changedFileCount: 0 } }, null) ?? assert.fail("no check");
  store.insertCheckerTicket("verifier-1", { kind: "verifier", coordinatorId: MANAGER, issueId, checkId: check.id }, 3_000);
  store.bindTicket("verifier-1", "thr_verifier", 1_000);
  const next: NewAgent = { coordinatorId: MANAGER, issueId, ticket: "agent-2", placement: { kind: "worktree" }, base: { kind: "joined", from: holder.id }, checkout: { environmentId: "env_1", branch: "bb/a1", head: null }, execution: EXECUTION, at: 4_000 };
  return { db, store, holder, handoffId, check, next };
}

test("a handover ends the holder as replaced with what it left, supersedes its waiting check and inserts the new agent with its inherited checkout, together", () => {
  const { store, holder, handoffId, check, next } = handingOver();
  assert.equal(store.replaceAgent(holder, handoffId, next), "a2");
  const [a1, a2] = store.agents(MANAGER);
  assert.deepEqual(a1?.ended, { how: "replaced", at: 4_000, left: handoffId });
  assert.deepEqual([a2?.base, a2?.checkout, a2?.ended], [{ kind: "joined", from: "a1" }, { environmentId: "env_1", branch: "bb/a1", head: null }, null]);
  assert.deepEqual(store.check(check.id)?.verdict, { state: "superseded" });
  assert.deepEqual(store.unannounced(MANAGER), [], "the manager, who handed the issue over, is told nothing");
  assert.equal(store.replaceAgent(holder, null, { ...next, ticket: "agent-3" }), null, "a holder that no longer holds is replaced once");
  assert.equal(store.agents(MANAGER).length, 2);
});

test("a handover whose insert fails writes nothing: the holder still holds, and its check still runs", () => {
  const { db, store, holder, handoffId, check, next } = handingOver();
  const allow = failWrites(db, "INSERT", "agents");
  assert.throws(() => store.replaceAgent(holder, handoffId, next), /forced failure/);
  assert.deepEqual(
    store.agents(MANAGER).map(({ id, ended }) => [id, ended]),
    [["a1", null]],
  );
  assert.equal(store.check(check.id)?.verdict.state, "running");
  assert.equal(store.roleFor("thr_x", "agent-2"), null, "no ticket minted");
  allow();
  assert.equal(store.replaceAgent(holder, handoffId, next), "a2");
});

test("both lists are newest first: the regional managers not started yet, and the started ones", () => {
  const store = openStore(memoryStorage().storage);
  for (const [id, n, at] of [[MANAGER, 1, 1_000], [OTHER_MANAGER, 2, 2_000]] as const) store.insertCoordinator({ id, ticket: `ticket-${n}`, ...SCOUT, name: `Scout ${n}`, createdAt: at });
  assert.deepEqual(store.notStarted().map(({ name }) => name), ["Scout 2", "Scout 1"]);

  for (const [id, n] of [[MANAGER, 1], [OTHER_MANAGER, 2]] as const) {
    store.startsOn(id, "prj_1", issueKeyOf("Webhooks"));
    store.bindTicket(`ticket-${n}`, `thr_${n}`, 1_000);
  }
  assert.deepEqual(store.coordinators().map(({ threadId }) => threadId), ["thr_2", "thr_1"]);
});

test("a regional manager's stored name changes before its start only: once started, its thread's title is its name", () => {
  const store = openStore(memoryStorage().storage);
  store.insertCoordinator({ id: MANAGER, ticket: "ticket-1", ...SCOUT, createdAt: 1_000 });
  store.rename(MANAGER, "Scout 2");
  assert.deepEqual(store.startOf(MANAGER), { kind: "not-started", ticket: "ticket-1", name: "Scout 2" });

  store.setProfile(MANAGER, { description: "Finds work", avatar: AVATAR });
  assert.deepEqual(store.notStarted(), [{ id: MANAGER, name: "Scout 2", description: "Finds work", avatar: AVATAR }]);
});

test("every write to what an issue's feed reads counts for that issue as it commits, and only for it; a dependency counts for both its issues; a write rolled back counts nothing", () => {
  const { db, store } = freshStore();
  store.startsOn(MANAGER, "prj_1", issueKeySchema.parse("BBP"));
  const issues = Array.from({ length: 19 }, (_, i) => filedIssue(store, MANAGER, newIssue({ title: `Issue ${i + 1}` }), 2_000).id);
  const [bbp7, bbp19] = [issues[6] ?? assert.fail(), issues[18] ?? assert.fail()];
  assert.deepEqual([bbp7, bbp19], ["BBP-7", "BBP-19"]);
  /** The issues whose count `write` moved. */
  const moved = (write: () => unknown): string[] => {
    const before = store.issueWrites(MANAGER);
    write();
    return [...store.issueWrites(MANAGER)].filter(([id, writes]) => before.get(id) !== writes).map(([id]) => id);
  };
  const agentId = startAgent(store, bbp19, "agent-1");
  const report = { summary: "Retries land", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [] };
  const done = (at: number): Copied<NewHandoff> => ({ id: handoffIdSchema.parse(randomUUID()), coordinatorId: MANAGER, issueId: bbp19, agentId, at, turnSeq: at, ...report, status: "done", delivery: { kind: "commit", headSha: "a".repeat(40), prUrl: null } });
  const unheld = { requireUnheld: false, closes: new Map(), at: 3_000 };

  assert.deepEqual(moved(() => store.insertHandoff(done(3_000), { kind: "unread", reason: "unused" }, null)), [bbp19], "a handoff");
  assert.deepEqual(moved(() => store.updateIssue(MANAGER, bbp19, { dependsOn: { add: [bbp7], remove: [] } }, unheld)).sort(), [bbp19, bbp7].sort(), "a dependency");
  assert.deepEqual(moved(() => store.insertDecision(MANAGER, { question: "Which queue?", context: null, details: null, options: [], recommended: null, issueId: bbp7 }, [], 3_100)), [bbp7], "a question about it");
  assert.deepEqual(moved(() => store.updateIssue(MANAGER, bbp19, { decision: { text: "SQS", at: 3_200 } }, unheld)), [bbp19], "a decision recorded on it");
  assert.deepEqual(moved(() => store.insertEvent(MANAGER, { kind: "unblocked", issueId: bbp19, by: bbp7, closedAs: "done" }, 3_300)), [bbp19], "an inbox event naming it");
  assert.deepEqual(moved(() => store.insertEvent(MANAGER, { kind: "verification-toggled", verify: false }, 3_400)), [], "an event naming no issue");
  const facts = store.factWrites(MANAGER);
  const seen = [{ issue: store.issue(MANAGER, bbp7) ?? assert.fail("no BBP-7"), status: "todo" as const }];
  assert.deepEqual(moved(() => store.observeStatuses(MANAGER, seen, 3_450)), [bbp7], "a status observed in its log");
  assert.equal(store.factWrites(MANAGER), facts, "a status observed is no fact a view is read from, so it never overtakes the read it was observed from");
  assert.deepEqual(moved(() => store.insertReminder(MANAGER, { note: "Look again", dueAt: 9_000, everyMs: null })), [], "a reminder");
  assert.deepEqual(moved(() => filedIssue(store, OTHER_MANAGER, newIssue(), 3_500)), [], "another manager's issue");

  const allow = failWrites(db, "INSERT", "checks");
  assert.deepEqual(moved(() => assert.throws(() => store.insertHandoff(done(4_000), { kind: "unread", reason: "unused" }, null), /forced failure/)), [], "a handoff whose check failed to write");
  allow();
  assert.deepEqual(moved(() => store.insertHandoff(done(4_000), { kind: "unread", reason: "unused" }, null)), [bbp19], "the same handoff, retried");
});

test("a verdict and a review stored before they kept their time take their check's announcement's time as the plugin upgrades, else the check's own", () => {
  const { db, storage } = memoryStorage();
  const times = MIGRATIONS.findIndex((statement) => statement.includes("json_set(verdict, '$.at'"));
  storage.migrate(db, MIGRATIONS.slice(0, times));
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at, issue_key) VALUES (?, 'ticket-1', 'prj_1', 1, 1000, 'WEB')").run(MANAGER);
  db.prepare("INSERT INTO issues (coordinator_id, id, kind, title, description, done_criteria, rest, created_at) VALUES (?, 'WEB-1', 'build', 'Retries', 'Lost deliveries.', '[\"npm test passes\"]', 'todo', 1000)").run(MANAGER);
  const returned = {
    state: "returned",
    verifierThreadId: "thr_verifier",
    headSha: "a".repeat(40),
    checkout: { headSha: "a".repeat(40), changedFiles: [], changedFileCount: 0 },
    criteria: [{ criterion: "npm test passes", result: "fail", shows: "Ran it.", evidence: "# fail 1" }],
    findings: [],
    triage: [{ result: "confirmed", reason: "Seen." }],
    model: { providerId: "claude-code", model: "sonnet" },
    sameModel: false,
    settlement: { kind: "sent-back", round: 1, ci: { kind: "none" } },
  };
  const reported = { state: "reported", reviewerThreadId: "thr_reviewer", findings: [{ file: "src/retry.ts", line: 4, severity: "must-fix", claim: "No cap." }], model: { providerId: "codex", model: "gpt-5.4" } };
  const subject = { kind: "final", defaultBranch: "main", merged: [] };
  const check = (id: string, verdict: object, review: object, at: number) =>
    db.prepare("INSERT INTO checks (id, coordinator_id, issue_id, subject, criteria, verdict, review, at) VALUES (?, ?, 'WEB-1', ?, '[\"npm test passes\"]', ?, ?, ?)").run(id, MANAGER, JSON.stringify(subject), JSON.stringify(verdict), JSON.stringify(review), at);
  const announced = "4f1e2d3c-1b2a-4c9d-8e7f-6a5b4c3d2e1f";
  const unannounced = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";
  check(announced, returned, reported, 2_000);
  check(unannounced, { state: "could-not-run", verifierThreadId: null, reason: "bb did not start a verifier" }, { state: "missed", reviewerThreadId: null, reason: "bb did not start a reviewer" }, 2_500);
  const event = (event: object, at: number) => db.prepare("INSERT INTO events (coordinator_id, event, at) VALUES (?, ?, ?)").run(MANAGER, JSON.stringify(event), at);
  event({ kind: "sent-back", issueId: "WEB-1", agentId: "a1", checkId: announced, round: 1 }, 7_000);
  event({ kind: "checked", issueId: "WEB-1", checkId: announced }, 9_000);

  const store = openStore(storage);
  const [first, second] = [store.check(checkIdSchema.parse(announced)), store.check(checkIdSchema.parse(unannounced))];
  assert.deepEqual([first?.verdict.state === "returned" && first.verdict.at, first?.review.state === "reported" && first.review.at], [7_000, 7_000], "the sent-back event's time, the earliest naming its check");
  assert.deepEqual([second?.verdict.state === "could-not-run" && second.verdict.at, second?.review.state === "missed" && second.review.at], [2_500, 2_500], "none announced it: the check's own time");
});

test("a reported review stored before findings had an origin, a title or earlier answers reads with every finding new, titled by its claim's first sentence clipped to 80 characters, and no earlier answers, its verdict's triage joined to them", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, [...MIGRATIONS]);
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at, issue_key) VALUES (?, 'ticket-1', 'prj_1', 1, 1000, 'WEB')").run(MANAGER);
  db.prepare("INSERT INTO issues (coordinator_id, id, kind, title, description, done_criteria, rest, created_at) VALUES (?, 'WEB-1', 'build', 'Retries', 'Lost deliveries.', '[\"npm test passes\"]', 'todo', 1000)").run(MANAGER);
  // As a release before origins and titles stored them: no origin or title on a finding, no earlier on the review.
  const long = "The retry loop doubles its delay on every failure with no upper bound at all, so a dead endpoint waits for hours";
  const findings = [
    { file: "src/retry.ts", line: 4, severity: "must-fix", claim: "No cap. The delay doubles forever." },
    { file: "src/retry.css", line: null, severity: "nit", claim: "The rollback never\nclears the cache. A retry sees stale state." },
    { file: "src/retry.ts", line: 9, severity: "should-fix", claim: `${long}.\nSee line 9.` },
  ];
  const review = { state: "reported", at: 3_000, reviewerThreadId: "thr_reviewer", findings, model: { providerId: "codex", model: "gpt-5.4" } };
  const verdict = {
    state: "returned",
    at: 4_000,
    verifierThreadId: "thr_verifier",
    headSha: "a".repeat(40),
    checkout: { headSha: "a".repeat(40), changedFiles: [], changedFileCount: 0 },
    criteria: [{ criterion: "npm test passes", result: "pass", shows: "Ran it.", evidence: "# pass 1" }],
    findings: [],
    triage: [
      { result: "anchored", anchor: "brief", reason: "Seen." },
      { result: "rejected", reason: "Matches." },
      { result: "confirmed", reason: "Seen." },
    ],
    mustFixFails: true,
    model: { providerId: "claude-code", model: "sonnet" },
    sameModel: false,
    settlement: { kind: "checked", refused: null, ci: { kind: "none" } },
  };
  // why a branch: every check's subject has one once the plugin's migrations ran (migrations.ts).
  const subject = { kind: "handoff", agentId: "a1", handoffId: randomUUID(), headSha: "a".repeat(40), prUrl: null, branch: null };
  const id = randomUUID();
  db.prepare("INSERT INTO checks (id, coordinator_id, issue_id, subject, criteria, verdict, review, at) VALUES (?, ?, 'WEB-1', ?, '[\"npm test passes\"]', ?, ?, 2000)").run(
    id,
    MANAGER,
    JSON.stringify(subject),
    JSON.stringify(verdict),
    JSON.stringify(review),
  );

  const check = openStore(storage).check(checkIdSchema.parse(id)) ?? assert.fail("no check");
  // why the second whole: a claim wrapped mid-sentence keeps its first sentence, on one line.
  const titles = ["No cap.", "The rollback never clears the cache.", `${long.slice(0, 79)}…`];
  assert.equal(titles[2]?.length, 80);
  assert.deepEqual(check.review.state === "reported" && [check.review.findings, check.review.earlier], [findings.map((finding, i) => ({ ...finding, title: titles[i], origin: "new" })), []]);
  assert.deepEqual(check.verdict.state === "returned" && check.verdict.triage.map(({ title, origin, result }) => [title, origin, result]), [
    ["No cap.", "new", "anchored"],
    [titles[1], "new", "rejected"],
    [titles[2], "new", "confirmed"],
  ]);
});

test("a check stored before checks kept their work's branch gets its agent's branch as last recorded when the store opens", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((statement) => statement.includes("json_set(subject, '$.branch'"))));
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at, issue_key) VALUES (?, 'ticket-1', 'prj_1', 1, 1000, 'WEB')").run(MANAGER);
  db.prepare("INSERT INTO issues (coordinator_id, id, kind, title, description, done_criteria, rest, created_at) VALUES (?, 'WEB-1', 'build', 'Retries', 'Lost deliveries.', '[\"npm test passes\"]', 'todo', 1000)").run(MANAGER);
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('agent-1', 'thr_b', '{}', 1100)").run();
  db.prepare("INSERT INTO agents (coordinator_id, id, issue_id, ticket, placement, base, execution, branch, started_at) VALUES (?, 'a1', 'WEB-1', 'agent-1', '{}', '{}', '{}', 'bb/thr_b', 1100)").run(MANAGER);
  const handoffId = randomUUID();
  db.prepare("INSERT INTO handoffs (id, coordinator_id, issue_id, agent_id, report, turn_seq, at) VALUES (?, ?, 'WEB-1', 'a1', '{}', 1, 2000)").run(handoffId, MANAGER);
  // As a release before branches were kept: no branch on the subject.
  const subject = { kind: "handoff", agentId: "a1", handoffId, headSha: "a".repeat(40), prUrl: null };
  const id = randomUUID();
  db.prepare("INSERT INTO checks (id, coordinator_id, issue_id, handoff_id, subject, criteria, verdict, review, at) VALUES (?, ?, 'WEB-1', ?, ?, '[\"npm test passes\"]', ?, '{\"state\":\"queued\"}', 2000)").run(
    id,
    MANAGER,
    handoffId,
    JSON.stringify(subject),
    JSON.stringify({ state: "queued", checkout: null }),
  );

  const check = openStore(storage).check(checkIdSchema.parse(id)) ?? assert.fail("no check");
  assert.deepEqual(check.subject, { ...subject, branch: "bb/thr_b" });
});

test("a handoff stored before handoffs stood through later turns stands through its own turn when it is its agent's latest, and an earlier one of the same agent stands no more", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((statement) => statement.includes("ADD COLUMN stands_through"))));
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at, issue_key) VALUES (?, 'ticket-1', 'prj_1', 1, 1000, 'WEB')").run(MANAGER);
  db.prepare("INSERT INTO issues (coordinator_id, id, kind, title, description, done_criteria, rest, created_at) VALUES (?, 'WEB-1', 'build', 'Retries', 'Lost deliveries.', '[\"npm test passes\"]', 'todo', 1000)").run(MANAGER);
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('agent-1', 'thr_b', '{}', 1100)").run();
  db.prepare("INSERT INTO agents (coordinator_id, id, issue_id, ticket, placement, base, execution, started_at) VALUES (?, 'a1', 'WEB-1', 'agent-1', '{}', '{}', '{}', 1100)").run(MANAGER);
  const report = JSON.stringify({ status: "done", summary: "Retries land", did: [], evidence: [], concerns: [], deviations: [], findings: [], attachments: [], delivery: { kind: "commit", headSha: "a".repeat(40), prUrl: null } });
  const [earlier, latest] = [randomUUID(), randomUUID()];
  db.prepare("INSERT INTO handoffs (id, coordinator_id, issue_id, agent_id, report, turn_seq, at) VALUES (?, ?, 'WEB-1', 'a1', ?, 7, 2000)").run(earlier, MANAGER, report);
  db.prepare("INSERT INTO handoffs (id, coordinator_id, issue_id, agent_id, report, turn_seq, at) VALUES (?, ?, 'WEB-1', 'a1', ?, 12, 3000)").run(latest, MANAGER, report);

  const store = openStore(storage);
  assert.deepEqual(
    [earlier, latest].map((id) => store.handoff(handoffIdSchema.parse(id))?.handoff.standsThrough),
    [null, 12],
  );
});

test("a snapshot, a pr event, a settled CI verdict and an unavailable reason stored by 0.22.0, before forge, read back as GitHub's, the reason on no forge, every other field as stored", () => {
  const { db, storage, store } = freshStore();
  const issue = filedIssue(store, MANAGER, newIssue(), 1_500);
  const agentId = startAgent(store, issue.id, "agent-1");
  // As 0.22.0 wrote them: no forge on the snapshot, the event's pull request, the verdict's CI or the reason.
  const snapshot = { number: 41, url: "https://github.com/acme/webhooks/pull/41", state: "open", draft: false, review: "none", ci: "fail", headSha: "a".repeat(40), failedChecks: ["test (node 22)"] };
  const unavailable = { kind: "transient", reason: "couldn't reach GitHub" };
  const ci = { kind: "fail", number: 41, failedChecks: ["test (node 22)"] };
  db.prepare("INSERT INTO pr_snapshots (coordinator_id, branch, snapshot, head_seen_at, read_at, handoff_at_read, unavailable, polled_at) VALUES (?, 'bb/retries', ?, 2000, 2050, NULL, ?, 2100)").run(MANAGER, JSON.stringify(snapshot), JSON.stringify(unavailable));
  db.prepare("INSERT INTO events (coordinator_id, event, at) VALUES (?, ?, 2050)").run(MANAGER, JSON.stringify({ kind: "pr", issueId: issue.id, agentId, pr: snapshot, changes: ["ci-failed"] }));
  const verdict = {
    state: "returned",
    at: 4_000,
    verifierThreadId: "thr_verifier",
    headSha: "a".repeat(40),
    checkout: { headSha: "a".repeat(40), changedFiles: [], changedFileCount: 0 },
    criteria: [{ criterion: "npm test passes", result: "pass", evidence: "# pass 1" }],
    findings: [],
    triage: [],
    mustFixFails: true,
    model: { providerId: "claude-code", model: "sonnet" },
    sameModel: false,
    settlement: { kind: "checked", refused: null, ci },
  };
  const subject = { kind: "handoff", agentId, handoffId: randomUUID(), headSha: "a".repeat(40), prUrl: snapshot.url, branch: "bb/retries" };
  const id = randomUUID();
  db.prepare("INSERT INTO checks (id, coordinator_id, issue_id, subject, criteria, verdict, review, at) VALUES (?, ?, ?, ?, '[\"npm test passes\"]', ?, '{\"state\":\"queued\"}', 3000)").run(id, MANAGER, issue.id, JSON.stringify(subject), JSON.stringify(verdict));

  const reopened = openStore(storage);
  assert.deepEqual(reopened.prOfBranch(MANAGER, "bb/retries"), { snapshot: { ...snapshot, forge: "github" }, headSeenAt: 2_000, readAt: 2_050, handoffAtRead: null, unavailable: { ...unavailable, forge: null }, polledAt: 2_100 });
  assert.deepEqual(
    reopened.unannounced(MANAGER).map(({ event }) => event),
    [{ kind: "pr", issueId: issue.id, agentId, pr: { ...snapshot, forge: "github" }, changes: ["ci-failed"] }],
  );
  const check = reopened.check(checkIdSchema.parse(id)) ?? assert.fail("no check");
  assert.deepEqual(check.verdict.state === "returned" && check.verdict.settlement, { kind: "checked", refused: null, ci: { ...ci, forge: "github" } });
});

test("answers stored before a question kept how it was settled read as answered in its card, a question naming no issue included; open ones stay open", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.indexOf("ALTER TABLE decisions ADD COLUMN outcome TEXT")));
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at, issue_key) VALUES (?, 'ticket-1', 'prj_1', 1, 1000, 'WEB')").run(MANAGER);
  db.prepare("INSERT INTO issues (coordinator_id, id, kind, title, description, done_criteria, rest, created_at) VALUES (?, 'WEB-1', 'build', 'Retries', 'Lost deliveries.', '[\"npm test passes\"]', 'todo', 1000)").run(MANAGER);
  // As the release before stored them: the answer and its time in their own columns.
  const ask = db.prepare("INSERT INTO decisions (coordinator_id, issue_id, question, options, asked_at, answer, answered_at) VALUES (?, ?, ?, '[\"Yes\",\"No\"]', 2000, ?, ?)");
  ask.run(MANAGER, "WEB-1", "Ship on Friday?", "Yes", 3_000);
  ask.run(MANAGER, null, "Use MIT?", "MIT, and a NOTICE file", 3_100);
  ask.run(MANAGER, "WEB-1", "Tag it?", null, null);

  const store = openStore(storage);

  assert.deepEqual(store.decisions(MANAGER).map(({ question, outcome }) => [question, outcome]), [
    ["Ship on Friday?", { kind: "answered", text: "Yes", source: { kind: "feed" }, at: 3_000 }],
    // why the card even on no issue: before its row opened the manager's thread, the Board answered it as a card does.
    ["Use MIT?", { kind: "answered", text: "MIT, and a NOTICE file", source: { kind: "feed" }, at: 3_100 }],
    ["Tag it?", null],
  ]);
  const columns = db.prepare("SELECT name FROM pragma_table_info('decisions')").all().map((row) => z.object({ name: z.string() }).parse(row).name);
  assert.ok(!columns.includes("answer") && !columns.includes("answered_at"), "the old columns are gone");
});

test("a question stored before options had details reads each option as its label with no details, and no context; one with no options reads none", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((statement) => statement.includes("json_object('label', value, 'details', NULL)"))));
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_a', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, verify, created_at, issue_key) VALUES (?, 'ticket-1', 'prj_1', 1, 1000, 'WEB')").run(MANAGER);
  db.prepare("INSERT INTO issues (coordinator_id, id, kind, title, description, done_criteria, rest, created_at) VALUES (?, 'WEB-1', 'build', 'Retries', 'Lost deliveries.', '[\"npm test passes\"]', 'todo', 1000)").run(MANAGER);
  // As the release before stored them: each option a label alone, in the order the card numbers them.
  const ask = db.prepare("INSERT INTO decisions (coordinator_id, issue_id, question, options, recommended, asked_at) VALUES (?, 'WEB-1', ?, ?, ?, 2000)");
  ask.run(MANAGER, "Which queue?", JSON.stringify(["SQS", "Redis", "Kafka"]), "Redis");
  ask.run(MANAGER, "Anything else?", "[]", null);

  const store = openStore(storage);

  assert.deepEqual(store.decisions(MANAGER).map(({ question, context, options, recommended }) => ({ question, context, options, recommended })), [
    { question: "Which queue?", context: null, options: [{ label: "SQS", details: null }, { label: "Redis", details: null }, { label: "Kafka", details: null }], recommended: "Redis" },
    { question: "Anything else?", context: null, options: [], recommended: null },
  ]);
});

test("a manager's compaction threshold survives a reopen, null sets it back to the default, and each change, not a repeat, is recorded for it", () => {
  const { storage, store } = freshStore();
  assert.equal(store.compactAt(MANAGER), null, "the default until set");

  store.setCompactAt(MANAGER, { kind: "percent", percent: 30 }, 2_000);
  store.setCompactAt(MANAGER, { kind: "percent", percent: 30 }, 2_100);
  const reopened = openStore(storage);
  assert.deepEqual(reopened.compactAt(MANAGER), { kind: "percent", percent: 30 });
  assert.equal(reopened.compactAt(OTHER_MANAGER), null, "another manager keeps its own");

  reopened.setCompactAt(MANAGER, { kind: "tokens", tokens: 120_000 }, 2_200);
  assert.deepEqual(openStore(storage).compactAt(MANAGER), { kind: "tokens", tokens: 120_000 });
  reopened.setCompactAt(MANAGER, null, 2_300);
  assert.equal(openStore(storage).compactAt(MANAGER), null);

  assert.deepEqual(
    reopened.unannounced(MANAGER).map(({ at, event }) => [at, event]),
    [
      [2_000, { kind: "compact-at-changed", compactAt: { kind: "percent", percent: 30 } }],
      [2_200, { kind: "compact-at-changed", compactAt: { kind: "tokens", tokens: 120_000 } }],
      [2_300, { kind: "compact-at-changed", compactAt: null }],
    ],
  );
});

test("a threshold set whose event fails to write leaves the threshold as it was; the same set then takes, with its event", () => {
  const { db, store } = freshStore();
  const restore = failWrites(db, "INSERT", "events");

  assert.throws(() => store.setCompactAt(MANAGER, { kind: "percent", percent: 30 }, 2_000), /forced failure/);
  assert.equal(store.compactAt(MANAGER), null);

  restore();
  store.setCompactAt(MANAGER, { kind: "percent", percent: 30 }, 2_100);
  assert.deepEqual(store.compactAt(MANAGER), { kind: "percent", percent: 30 });
  assert.deepEqual(store.unannounced(MANAGER).map(({ event }) => event), [{ kind: "compact-at-changed", compactAt: { kind: "percent", percent: 30 } }]);
});

test("what the plugin's compaction left is written only over the reading it was decided on, survives a reopen, and starts over at each compaction", () => {
  const { storage, store } = freshStore();
  assert.equal(store.afterCompaction(MANAGER), null, "never compacted");

  store.compacted(MANAGER, 7);
  const awaiting = { kind: "awaiting", afterTurnSeq: 7 } as const;
  const measured = { kind: "measured", turnSeq: 9, turnId: "t9", usedTokens: 30_000, settled: false } as const;
  assert.equal(store.measuredAfterCompaction(MANAGER, awaiting, measured), true);
  assert.equal(store.measuredAfterCompaction(MANAGER, awaiting, { ...measured, usedTokens: 40_000 }), false, "a reading decided on before the last landed is dropped");
  assert.deepEqual(openStore(storage).afterCompaction(MANAGER), measured);
  assert.equal(store.afterCompaction(OTHER_MANAGER), null, "another manager keeps its own");

  store.compacted(MANAGER, 12);
  assert.equal(store.measuredAfterCompaction(MANAGER, measured, { ...measured, settled: true }), false, "a reading of the wake before the plugin compacted again is dropped");
  assert.deepEqual(store.afterCompaction(MANAGER), { kind: "awaiting", afterTurnSeq: 12 });
});

const chatRoles = (db: ReturnType<typeof freshStore>["db"]) => countOf(db, "SELECT COUNT(*) AS n FROM roles WHERE json_extract(role, '$.kind') = 'chat'");

for (const [write, table] of [
  ["INSERT", "roles"],
  ["UPDATE", "coordinators"],
] as const) {
  test(`AC1, as amended: a chat ticket whose ${write} on ${table} fails writes nothing; the same call then mints it with its role, once, and tells the manager nothing yet`, () => {
    const { db, store } = freshStore();
    const restore = failWrites(db, write, table);

    assert.throws(() => store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000), /forced failure/);
    assert.equal(chatRoles(db), 0);
    assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM coordinators WHERE chat_ticket IS NOT NULL"), 0);

    restore();
    const { ticket, threadId } = store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_100);
    assert.equal(threadId, null);
    assert.deepEqual(store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_200), { ticket, threadId: null, deskId: "rm-chat-codex" }, "a second call on its desk keeps the first ticket");
    assert.equal(chatRoles(db), 1);
    assert.deepEqual(store.roleFor("thr_x", ticket), { kind: "chat", coordinatorId: MANAGER, deskId: "rm-chat-codex" });
    assert.deepEqual(store.unannounced(MANAGER), [], "an unbound chat is none the manager is told of");
  });
}

for (const [write, table] of [
  ["UPDATE", "roles"],
  ["INSERT", "events"],
] as const) {
  test(`AC1, as amended: a chat binding whose ${write} on ${table} fails leaves the chat unbound and the manager untold; the same bind then takes, with its update, once`, () => {
    const { db, store } = freshStore();
    const { ticket } = store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000);
    const restore = failWrites(db, write, table);

    assert.throws(() => store.bindTicket(ticket, "thr_chat", 2_100), /forced failure/);
    assert.equal(store.chat(MANAGER), null);
    assert.deepEqual(store.unannounced(MANAGER), []);

    restore();
    assert.deepEqual(store.bindTicket(ticket, "thr_chat", 2_200), { kind: "chat", coordinatorId: MANAGER, deskId: "rm-chat-codex" });
    assert.equal(store.bindTicket(ticket, "thr_chat", 2_300), null, "a second bind changes nothing");
    assert.equal(store.chat(MANAGER)?.threadId, "thr_chat");
    assert.deepEqual(store.unannounced(MANAGER).map(({ event, at }) => [event, at]), [[{ kind: "chat-switched", on: true }, 2_200]]);
  });
}

for (const [write, table] of [
  ["DELETE", "roles"],
  ["INSERT", "roles"],
  ["UPDATE", "coordinators"],
] as const) {
  test(`a chat ticket no thread bound, asked for on another desk, as a start sent again on another provider: one whose ${write} on ${table} fails leaves the first ticket whole; the same call then replaces it, once; a bound one is kept`, () => {
    const { db, store } = freshStore();
    const first = store.ensureChatTicket(MANAGER, "rm-chat-claude-code", 2_000);
    const restore = failWrites(db, write, table);

    assert.throws(() => store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_100), /forced failure/);
    assert.deepEqual([store.chatOf(MANAGER), chatRoles(db)], [first, 1]);

    restore();
    const second = store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_200);
    assert.notEqual(second.ticket, first.ticket);
    assert.deepEqual([store.chatOf(MANAGER), chatRoles(db), store.roleFor("thr_x", first.ticket)], [{ ticket: second.ticket, threadId: null, deskId: "rm-chat-codex" }, 1, null]);
    assert.deepEqual(store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_300), second, "the same desk again changes nothing");

    store.bindTicket(second.ticket, "thr_chat", 2_400);
    assert.equal(store.ensureChatTicket(MANAGER, "rm-chat-claude-code", 2_500).ticket, second.ticket, "a bound chat is kept");
  });
}

const CHOICES: StartChoices = (({ input: _, ...choices }) => choices)(newThreadRequest("Migrate the webhook service"));
const STARTS_IN_CHAT = { projectId: "prj_1", issueKey: issueKeySchema.parse("WEB"), deskId: "rm-chat-claude-code", choices: CHOICES };

for (const [write, table] of [
  ["UPDATE", "coordinators"],
  ["INSERT", "roles"],
] as const) {
  test(`a start in a chat whose ${write} on ${table} fails writes none of its project, choices or ticket; the same call then writes them, once`, () => {
    const { db, storage } = memoryStorage();
    const store = openStore(storage);
    store.insertCoordinator({ id: MANAGER, ticket: "ticket-1", ...SCOUT, createdAt: 1_000 });
    const restore = failWrites(db, write, table);

    assert.throws(() => store.startsInChat(MANAGER, STARTS_IN_CHAT, 2_000), /forced failure/);
    assert.deepEqual([store.chatOf(MANAGER), countOf(db, "SELECT COUNT(*) AS n FROM coordinators WHERE project_id <> '' OR start_choices IS NOT NULL")], [null, 0]);

    restore();
    const { ticket } = store.startsInChat(MANAGER, STARTS_IN_CHAT, 2_100);
    assert.deepEqual(store.startsInChat(MANAGER, STARTS_IN_CHAT, 2_200).ticket, ticket, "again, the same ticket");
    assert.equal(chatRoles(db), 1);
    assert.deepEqual(store.workToStart(MANAGER), null, "no work thread to start before the chat binds");
  });
}

test("a manager started in a chat is started once its chat binds, listed with no work thread, and its work thread starts on the choices kept; that chat's bind tells it nothing, as it isn't running; its work thread's bind makes it a manager like any other", () => {
  const store = openStore(memoryStorage().storage);
  store.insertCoordinator({ id: MANAGER, ticket: "ticket-1", ...SCOUT, createdAt: 1_000 });
  const { ticket } = store.startsInChat(MANAGER, STARTS_IN_CHAT, 2_000);
  assert.deepEqual([store.startOf(MANAGER)?.kind, store.listed(), store.notStarted().length], ["not-started", [], 1], "not started while only its ticket exists");

  store.bindTicket(ticket, "thr_chat", 2_100);
  assert.deepEqual(store.startOf(MANAGER), { kind: "started", threadId: "thr_chat" });
  assert.deepEqual(store.listed().map(({ threadId, workThreadId, projectId }) => [threadId, workThreadId, projectId]), [["thr_chat", null, "prj_1"]]);
  assert.deepEqual([store.notStarted(), store.coordinators(), store.chat(MANAGER), store.speaksInChat(MANAGER)], [[], [], null, true]);
  assert.deepEqual(store.workToStart(MANAGER), { ticket: "ticket-1", name: "Scout", choices: CHOICES });
  assert.deepEqual(store.unannounced(MANAGER), [], "no chat-switched update: its work thread starts with the chat's rules");

  store.bindTicket("ticket-1", "thr_work", 2_200);
  assert.deepEqual([store.chat(MANAGER)?.workThreadId, store.coordinator(MANAGER)?.threadId, store.workToStart(MANAGER)], ["thr_work", "thr_chat", null]);
  assert.deepEqual(store.listed().map(({ workThreadId }) => workThreadId), ["thr_work"]);
});

test("a chat start bb refused is taken back whole: no ticket, no choices, and the manager not started", () => {
  const { db, storage } = memoryStorage();
  const store = openStore(storage);
  store.insertCoordinator({ id: MANAGER, ticket: "ticket-1", ...SCOUT, createdAt: 1_000 });
  store.startsInChat(MANAGER, STARTS_IN_CHAT, 2_000);

  store.discardUnboundChat(MANAGER);

  assert.deepEqual([store.chatOf(MANAGER), chatRoles(db), countOf(db, "SELECT COUNT(*) AS n FROM coordinators WHERE start_choices IS NOT NULL"), store.notStarted().length], [null, 0, 0, 1]);
});

test("a manager's chat binds through its ticket: the thread the user opens is then the chat, its work thread stays its own, and the chat reads with its desk", () => {
  const { store } = freshStore();
  const { ticket } = store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000);
  assert.equal(store.chat(MANAGER), null, "not bound yet");
  assert.equal(store.coordinator(MANAGER)?.threadId, "thr_manager_1");

  assert.deepEqual(store.bindTicket(ticket, "thr_chat", 1_000), { kind: "chat", coordinatorId: MANAGER, deskId: "rm-chat-codex" });
  assert.deepEqual(store.chat(MANAGER), { coordinatorId: MANAGER, threadId: "thr_chat", workThreadId: "thr_manager_1", deskId: "rm-chat-codex" });
  assert.deepEqual([store.coordinator(MANAGER)?.threadId, store.coordinator(MANAGER)?.workThreadId], ["thr_chat", "thr_manager_1"]);
  assert.deepEqual(store.coordinator(OTHER_MANAGER)?.threadId, "thr_manager_2", "another manager is untouched");
});

test("turning a manager's chat off drops its ticket and tells it, together: a failed write leaves its chat as it was, and the same drop then succeeds", () => {
  const { db, store } = freshStore();
  const { ticket } = store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000);
  store.bindTicket(ticket, "thr_chat", 2_100);
  const told = () => store.unannounced(MANAGER).map(({ event, at }) => [event, at]);

  const allow = failWrites(db, "INSERT", "events");
  assert.throws(() => store.dropChat(MANAGER, 3_000), /forced failure/);
  assert.equal(store.coordinator(MANAGER)?.threadId, "thr_chat", "the chat stays the thread the user opens");
  assert.deepEqual(told(), [[{ kind: "chat-switched", on: true }, 2_100]], "nothing told of the drop");

  allow();
  store.dropChat(MANAGER, 3_000);
  assert.deepEqual([store.chatOf(MANAGER), store.chat(MANAGER), store.coordinator(MANAGER)?.threadId], [null, null, "thr_manager_1"]);
  assert.deepEqual(told(), [[{ kind: "chat-switched", on: true }, 2_100], [{ kind: "chat-switched", on: false }, 3_000]]);
  assert.deepEqual(store.roleOfThread("thr_chat"), { kind: "chat", coordinatorId: MANAGER, deskId: "rm-chat-codex" }, "the old chat still resolves to its manager");

  store.dropChat(MANAGER, 4_000);
  assert.equal(told().length, 2, "a second drop tells nothing");
});

test("a chat ticket dropped before its chat bound tells the manager nothing, as it was never told of the chat; every chat bound is listed, oldest first", () => {
  const { store } = freshStore();
  const first = store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000);
  store.bindTicket(first.ticket, "thr_chat_1", 2_100);
  store.dropChat(MANAGER, 2_200);
  store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_300);
  store.dropChat(MANAGER, 2_400);

  assert.deepEqual(store.unannounced(MANAGER).map(({ event }) => event), [{ kind: "chat-switched", on: true }, { kind: "chat-switched", on: false }]);
  const third = store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_500);
  store.bindTicket(third.ticket, "thr_chat_3", 2_600);
  assert.deepEqual(store.chatThreadsOf(MANAGER), ["thr_chat_1", "thr_chat_3"]);
  assert.deepEqual(store.chatThreadsOf(OTHER_MANAGER), []);
});

test("a chat's refusal is kept until it is cleared or the chat is turned off; one that doesn't read as a refusal reads as none", () => {
  const { db, store } = freshStore();
  store.bindTicket(store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000).ticket, "thr_chat", 2_100);
  const refused = { reason: "Model sonnet is not available" };
  assert.equal(store.chatRefusal(MANAGER), null);

  store.keepChatRefusal(MANAGER, refused);
  assert.deepEqual([store.chatRefusal(MANAGER), store.chatRefusal(OTHER_MANAGER)], [refused, null]);
  store.keepChatRefusal(MANAGER, null);
  assert.equal(store.chatRefusal(MANAGER), null);

  store.keepChatRefusal(MANAGER, refused);
  store.dropChat(MANAGER, 3_000);
  assert.equal(store.chatRefusal(MANAGER), null, "it goes with the chat");

  for (const stored of ["{not json", JSON.stringify({ why: "No reason" })]) {
    db.prepare("UPDATE coordinators SET chat_refusal = ? WHERE id = ?").run(stored, MANAGER);
    assert.equal(store.chatRefusal(MANAGER), null, stored);
  }
});

/** Records a note of `chat`'s manager as the reply of the work turn at `workTurnSeq`, its id ending in `n`; whether it was. */
function replied(store: Store, chat: Chat, n: number, workTurnSeq: number, anchorSeq: number | null): { id: NoteId; recorded: boolean } {
  const id = noteIdSchema.parse(`reply-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
  const recorded = store.recordNote({ note: { id, coordinatorId: chat.coordinatorId, summary: "All green.", visual: null, details: null, urgency: "answer" }, chat, workTurnSeq, anchorSeq, at: 3_000, files: [] });
  return { id, recorded };
}

test("a work turn records one reply: a second reply in it is refused, one in the next turn is taken, and removing the manager removes them", () => {
  const { db, store } = freshStore();
  store.bindTicket(store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000).ticket, "thr_chat", 1_000);
  const chat = store.chat(MANAGER) ?? assert.fail("no chat");

  assert.equal(replied(store, chat, 1, 10, 11).recorded, true);
  assert.equal(replied(store, chat, 2, 10, 11).recorded, false);
  assert.equal(replied(store, chat, 3, 20, 21).recorded, true);

  store.removeCoordinator(MANAGER);
  assert.equal(store.coordinator(MANAGER), null);
  assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM chat_replies"), 0);
  assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM chat_notes"), 0);
  assert.equal(countOf(db, "SELECT COUNT(*) AS n FROM roles WHERE json_extract(role, '$.kind') = 'chat'"), 0);
});

test("a reply's anchor is searched for until settled: found, or its turn ended showing none, which is final", () => {
  const { store } = freshStore();
  store.bindTicket(store.ensureChatTicket(MANAGER, "rm-chat-codex", 2_000).ticket, "thr_chat", 1_000);
  const chat = store.chat(MANAGER) ?? assert.fail("no chat");
  replied(store, chat, 1, 10, 9);
  const wake = replied(store, chat, 2, 20, null).id;
  const quiet = replied(store, chat, 3, 30, null).id;
  assert.deepEqual(store.unanchoredReplies(chat.workThreadId), [{ id: wake, workTurnSeq: 20 }, { id: quiet, workTurnSeq: 30 }], "a reply anchored as it was posted is settled");

  store.anchorReply(wake, 25);
  store.anchorReply(quiet, null);

  assert.deepEqual(store.unanchoredReplies(chat.workThreadId), []);
});

test("a reply anchored before anchor searches were recorded is settled; one without an anchor is searched for again", () => {
  const { db, storage } = memoryStorage();
  storage.migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((statement) => statement.includes("ADD COLUMN anchor_searched"))));
  db.prepare("INSERT INTO roles (ticket, thread_id, role, created_at) VALUES ('ticket-1', 'thr_work', ?, 1000)").run(JSON.stringify({ kind: "coordinator", coordinatorId: MANAGER }));
  db.prepare("INSERT INTO coordinators (id, ticket, project_id, created_at) VALUES (?, 'ticket-1', 'prj_1', 1000)").run(MANAGER);
  const insert = db.prepare("INSERT INTO chat_replies (coordinator_id, id, chat_thread_id, work_thread_id, work_turn_seq, anchor_seq, at) VALUES (?, ?, 'thr_chat', 'thr_work', ?, ?, 3000)");
  insert.run(MANAGER, "reply-anchored", 10, 9);
  insert.run(MANAGER, "reply-unanchored", 20, null);

  assert.deepEqual(openStore(storage).unanchoredReplies("thr_work"), [{ id: "reply-unanchored", workTurnSeq: 20 }]);
});

/** The count a COUNT(*) AS n query reads. */
const countOf = (db: ReturnType<typeof freshStore>["db"], sql: string): number => z.object({ n: z.number() }).parse(db.prepare(sql).get()).n;
