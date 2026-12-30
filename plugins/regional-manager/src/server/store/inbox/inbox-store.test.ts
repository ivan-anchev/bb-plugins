import assert from "node:assert/strict";
import { test } from "node:test";
import { attachmentIdSchema, attachmentUrl, type CopiedFile } from "../../../model/attachment.ts";
import { decisionIdSchema, type AnswerSource, type Outcome } from "../../../model/decision.ts";
import { commentIdSchema } from "../../../model/feed/comment-id.ts";
import { closesOf } from "../../../model/issue/relations.ts";
import { issueViews, type IssueView } from "../../../model/issue/status.ts";
import type { PrSnapshot } from "../../../model/verdict/pr.ts";
import { askedOnNoIssue, failWrites, filedIssue, freshStore, MANAGER, newIssue, OTHER_MANAGER, takeUnread } from "../../testing/test-store.ts";

const CONTEXT = "Deliveries are lost on restart.\n\n| Queue | Deployed |\n| --- | --- |\n| SQS | yes |";
const OPTIONS = [{ label: "SQS", details: "Already deployed; **no** new infra." }, { label: "Redis", details: null }];

test("a decision names the issue it flags, its context, its options' details and the option it recommends, and is answered once", () => {
  const { store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const named = store.insertDecision(MANAGER, { question: "Which queue?", context: CONTEXT, details: null, options: OPTIONS, recommended: "SQS", issueId, askedBy: null }, [], 3_000);
  const open = store.insertDecision(MANAGER, { question: "Ship on Friday?", context: null, details: null, options: [], recommended: null, issueId, askedBy: null }, [], 3_100);

  assert.deepEqual(named, { id: "d1", issueId, question: "Which queue?", context: CONTEXT, details: null, options: OPTIONS, recommended: "SQS", askedAt: 3_000, outcome: null, cap: null, askedBy: null });
  assert.deepEqual(store.decision(named.id), named, "read back as stored");
  assert.equal(store.settleDecision(MANAGER, named.id, answered("SQS", 4_000)), "settled");
  assert.equal(store.settleDecision(MANAGER, named.id, answered("Redis", 4_100)), "already-settled");
  assert.equal(store.settleDecision(OTHER_MANAGER, open.id, answered("Yes", 4_100)), "unknown", "another manager's decision is not this one's");
  assert.equal(store.settleDecision(MANAGER, decisionIdSchema.parse("d9"), answered("Yes", 4_100)), "unknown");
  assert.deepEqual(store.decisions(MANAGER).map(({ id, outcome }) => [id, outcome]), [["d1", answered("SQS", 4_000)], ["d2", null]]);
  assert.deepEqual(store.unannounced(MANAGER).map(({ event }) => event), [{ kind: "decision-answered", decisionId: named.id }]);
});

test("a stored decision reads back as stored, with the rules for asking one checked only when it was asked: a label past 80 characters, two diagrams in its context and a cap of 0 still read", () => {
  const { db, store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const options = [{ label: "L".repeat(81), details: null }];
  const context = "```mermaid\ngraph LR\n```\n\n```mermaid\ngraph TD\n```";
  db.prepare("INSERT INTO decisions (coordinator_id, issue_id, question, context, options, asked_at, cap) VALUES (?, ?, 'Which?', ?, ?, 3_000, 0)").run(MANAGER, issueId, context, JSON.stringify(options));

  assert.deepEqual(store.decisions(MANAGER), [{ id: "d1", issueId, question: "Which?", context, details: null, options, recommended: null, askedAt: 3_000, outcome: null, cap: 0, askedBy: null }]);
  assert.deepEqual(store.issueDecisions(MANAGER, issueId).map((decision) => (decision.kind === "asked" ? [decision.options, decision.cap] : null)), [[options, 0]]);
});

test("decisions read in the order they were asked, d10 after d9", () => {
  const { store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const asked = Array.from({ length: 11 }, (_, n) => store.insertDecision(MANAGER, { question: `Q${n + 1}?`, context: null, details: null, options: [], recommended: null, issueId, askedBy: null }, [], 3_000 + n).id);

  assert.deepEqual(store.decisions(MANAGER).map(({ id }) => id), asked);
  assert.deepEqual(store.issueDecisions(MANAGER, issueId).map((decision) => (decision.kind === "asked" ? decision.id : null)), asked);
});

test("a question is stored with the bytes of the images its Markdown shows in one transaction: a failed write of either stores neither, and a retry stores both", () => {
  const { db, store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const image: CopiedFile = { id: attachmentIdSchema.parse("6f1d3c7e-2b4a-4c8e-9f0a-1b2c3d4e5f60"), name: "quiet-row.png", type: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };
  const asked = { question: "Which switch?", context: `![Quiet row](${attachmentUrl(MANAGER, image.id)} "quiet-row.png")`, details: null, options: OPTIONS, recommended: null, issueId, askedBy: null };
  const stored = () => ({ decisions: store.decisions(MANAGER).length, file: store.attachmentFile(MANAGER, image.id) !== null });

  for (const table of ["attachment_files", "decisions"]) {
    const allow = failWrites(db, "INSERT", table);
    assert.throws(() => store.insertDecision(MANAGER, asked, [image], 3_000), /forced failure/);
    assert.deepEqual(stored(), { decisions: 0, file: false }, `a failed write to ${table} stores neither`);
    allow();
  }

  const decision = store.insertDecision(MANAGER, asked, [image], 3_000);
  assert.deepEqual(stored(), { decisions: 1, file: true }, "the retry stores both");
  assert.equal(decision.context, asked.context);
  assert.deepEqual(store.attachmentFile(MANAGER, image.id), { name: "quiet-row.png", type: "image/png", bytes: Buffer.from(image.bytes) });
  assert.equal(store.attachmentFile(OTHER_MANAGER, image.id), null, "the image reads only within its manager");
});

test("a question stored before questions named an issue or a recommended option reads back on no issue, recommending none, and is answered", () => {
  const { storage, store } = freshStore();
  const id = askedOnNoIssue(storage, MANAGER, "Ship on Friday?", ["Yes", "No"], 3_000);

  assert.deepEqual(store.decisions(MANAGER), [{ id, issueId: null, question: "Ship on Friday?", context: null, details: null, options: [{ label: "Yes", details: null }, { label: "No", details: null }], recommended: null, askedAt: 3_000, outcome: null, cap: null, askedBy: null }]);
  assert.equal(store.settleDecision(MANAGER, id, answered("No", 4_000)), "settled");
  assert.deepEqual(store.decision(id)?.outcome, answered("No", 4_000));
});

test("a question whose write count fails to write is not stored, and the same call then stores it with its context, its options' details and its recommended option", () => {
  const { db, store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const asked = { question: "Which queue?", context: CONTEXT, details: null, options: OPTIONS, recommended: "Redis", issueId, askedBy: null };
  const writes = store.factWrites(MANAGER);
  const restore = failWrites(db, "UPDATE", "fact_writes");

  assert.throws(() => store.insertDecision(MANAGER, asked, [], 3_000), /forced failure/);
  assert.deepEqual([store.decisions(MANAGER), store.factWrites(MANAGER)], [[], writes], "the question's row was undone with its count");

  restore();
  const decision = store.insertDecision(MANAGER, asked, [], 3_100);
  assert.deepEqual(store.decisions(MANAGER), [{ id: decision.id, issueId, question: "Which queue?", context: CONTEXT, details: null, options: OPTIONS, recommended: "Redis", askedAt: 3_100, outcome: null, cap: null, askedBy: null }]);
  assert.equal(store.factWrites(MANAGER), writes + 1);
});

test("an answer that fails before the manager is told leaves the decision unanswered, and retried is answered and told once", () => {
  const { db, store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const decision = store.insertDecision(MANAGER, { question: "Which queue?", context: null, details: null, options: [{ label: "SQS", details: null }, { label: "Redis", details: null }], recommended: null, issueId, askedBy: null }, [], 3_000);

  const restore = failWrites(db, "INSERT", "events");
  assert.throws(() => store.settleDecision(MANAGER, decision.id, answered("SQS", 4_000)), /forced failure/);
  assert.equal(store.decision(decision.id)?.outcome, null);
  assert.deepEqual(store.unannounced(MANAGER), []);

  restore();
  assert.equal(store.settleDecision(MANAGER, decision.id, answered("SQS", 4_100)), "settled");
  assert.deepEqual(store.decision(decision.id)?.outcome, answered("SQS", 4_100));
  assert.deepEqual(store.unannounced(MANAGER).map(({ event }) => event), [{ kind: "decision-answered", decisionId: decision.id }]);
});

test("an answer the manager recorded from chat or a comment, or its withdrawal, settles a question for good and tells the manager nothing", () => {
  const { store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const ask = (question: string, at: number) => store.insertDecision(MANAGER, { question, context: null, details: null, options: [{ label: "Yes", details: null }, { label: "No", details: null }], recommended: null, issueId, askedBy: null }, [], at).id;
  const [chat, comment, moot] = [ask("Ship on Friday?", 3_000), ask("Tag it?", 3_100), ask("Wait for CI?", 3_200)];
  const fromComment: Outcome = { kind: "answered", text: "Yes, tag it", source: { kind: "comment", commentId: commentIdSchema.parse("m4") }, at: 4_100 };
  const withdrawn: Outcome = { kind: "withdrawn", reason: "Superseded by d9", at: 4_200 };

  assert.equal(store.settleDecision(MANAGER, chat, answered("No", 4_000, { kind: "chat" })), "settled");
  assert.equal(store.settleDecision(MANAGER, comment, fromComment), "settled");
  assert.equal(store.settleDecision(MANAGER, moot, withdrawn), "settled");
  assert.equal(store.settleDecision(MANAGER, moot, answered("Yes", 4_300)), "already-settled", "a withdrawn question takes no answer");
  assert.equal(store.settleDecision(MANAGER, chat, withdrawn), "already-settled", "an answered question can't be withdrawn");

  assert.deepEqual(store.decisions(MANAGER).map(({ outcome }) => outcome), [answered("No", 4_000, { kind: "chat" }), fromComment, withdrawn]);
  assert.deepEqual(store.unannounced(MANAGER), [], "only an answer in the card wakes the manager");
});

test("canceling an issue withdraws the manager's questions still open on it, as issue canceled, in the cancel's transaction, and leaves answered ones and the plugin's cap question as they are", () => {
  const { db, store } = freshStore();
  const { id: issueId } = filedIssue(store, MANAGER, newIssue(), 2_000);
  const { id: other } = filedIssue(store, MANAGER, newIssue(), 2_100);
  const ask = (question: string, on = issueId) => store.insertDecision(MANAGER, { question, context: null, details: null, options: [], recommended: null, issueId: on, askedBy: null }, [], 3_000).id;
  const [open, done, elsewhere] = [ask("Ship on Friday?"), ask("Tag it?"), ask("Rename it?", other)];
  store.settleDecision(MANAGER, done, answered("Yes", 3_500));
  db.prepare("INSERT INTO decisions (coordinator_id, issue_id, question, options, asked_at, cap) VALUES (?, ?, 'At its cap', '[]', 3600, 3)").run(MANAGER, issueId);

  const cancel = () => store.updateIssue(MANAGER, issueId, { closed: { as: "canceled", at: 5_000 } }, { requireUnheld: true, closes: closesOf([]), at: 5_000 });

  const restore = failWrites(db, "UPDATE", "decisions");
  assert.throws(cancel, /forced failure/);
  assert.equal(store.issue(MANAGER, issueId)?.closed, null, "a withdrawal that fails undoes the cancel");
  assert.equal(store.decision(open)?.outcome, null);
  restore();
  assert.ok(!("refused" in cancel()));

  assert.deepEqual(
    store.decisions(MANAGER).map(({ id, outcome }) => [id, outcome]),
    [[open, { kind: "withdrawn", reason: "issue canceled", at: 5_000 }], [done, answered("Yes", 3_500)], [elsewhere, null], [decisionIdSchema.parse("d4"), null]],
  );
});

test("a doorbell announces its events once; one that never reached its thread makes them unannounced again; a catch-up reads each once", () => {
  const { store } = freshStore();
  store.insertEvent(MANAGER, { kind: "coordinator-edited-files", fileCount: 2 }, 3_000);
  const [event] = store.unannounced(MANAGER);
  assert.deepEqual(store.coordinatorsToRing(), [MANAGER]);

  store.announce(MANAGER, [event!.id], "msg_1", 3_100);
  assert.deepEqual(store.coordinatorsToRing(), []);
  assert.deepEqual(store.doorbells(), [{ coordinatorId: MANAGER, workThreadId: "thr_manager_1", queuedMessageId: "msg_1" }]);
  assert.equal(store.announcesUnread(MANAGER, "msg_1"), true);

  store.reopenDoorbell("msg_1");
  assert.equal(store.doorbell(MANAGER), null);
  assert.deepEqual(store.unannounced(MANAGER), [event]);
  assert.equal(store.announcesUnread(MANAGER, "msg_1"), false, "the doorbell that never reached its thread announces nothing");

  store.announce(MANAGER, [event!.id], "msg_2", 3_150);
  assert.deepEqual(takeUnread(store, MANAGER, 3_200), [event]);
  assert.equal(store.announcesUnread(MANAGER, "msg_2"), false, "what it announced was read");
  assert.deepEqual(takeUnread(store, MANAGER, 3_300), []);
});

test("a doorbell whose queued message fails to be kept leaves its events unannounced, and retried announces them", () => {
  const { db, store } = freshStore();
  store.insertEvent(MANAGER, { kind: "coordinator-edited-files", fileCount: 2 }, 3_000);
  const [event] = store.unannounced(MANAGER);

  const restore = failWrites(db, "INSERT", "doorbells");
  assert.throws(() => store.announce(MANAGER, [event!.id], "msg_1", 3_100), /forced failure/);
  assert.deepEqual(store.unannounced(MANAGER), [event]);
  assert.equal(store.doorbell(MANAGER), null);

  restore();
  store.announce(MANAGER, [event!.id], "msg_1", 3_100);
  assert.deepEqual(store.unannounced(MANAGER), []);
  assert.equal(store.doorbell(MANAGER), "msg_1");
});

test("a reopen that fails before its events are unannounced keeps the doorbell, and retried makes them unannounced", () => {
  const { db, store } = freshStore();
  store.insertEvent(MANAGER, { kind: "coordinator-edited-files", fileCount: 2 }, 3_000);
  const [event] = store.unannounced(MANAGER);
  store.announce(MANAGER, [event!.id], "msg_1", 3_100);

  const restore = failWrites(db, "UPDATE", "events");
  assert.throws(() => store.reopenDoorbell("msg_1"), /forced failure/);
  assert.equal(store.doorbell(MANAGER), "msg_1");
  assert.deepEqual(store.unannounced(MANAGER), []);

  restore();
  store.reopenDoorbell("msg_1");
  assert.equal(store.doorbell(MANAGER), null);
  assert.deepEqual(store.unannounced(MANAGER), [event]);
});

test("a catch-up whose marking fails on its last event leaves every event it returned unread, and retried marks them all read", () => {
  const { db, store } = freshStore();
  store.insertEvent(MANAGER, { kind: "coordinator-edited-files", fileCount: 2 }, 3_000);
  store.insertEvent(MANAGER, { kind: "coordinator-tree-clean" }, 3_100);
  const events = store.unread(MANAGER);
  const last = events.at(-1) ?? assert.fail("no events");

  const restore = failWrites(db, "UPDATE", "events", `OLD.id = ${last.id}`);
  assert.throws(() => store.markRead(MANAGER, events.map(({ id }) => id), 3_200), /forced failure/);
  assert.deepEqual(store.unread(MANAGER), events, "the first event's mark was undone with the failed one");

  restore();
  store.markRead(MANAGER, events.map(({ id }) => id), 3_300);
  assert.deepEqual(store.unread(MANAGER), []);
});

test("a reminder fires once when due; a repeating one moves to its next time", () => {
  const { store } = freshStore();
  const once = store.insertReminder(MANAGER, { note: "Check CI", dueAt: 5_000, everyMs: null });
  const daily = store.insertReminder(MANAGER, { note: "Stand-up", dueAt: 5_000, everyMs: 86_400_000 });
  assert.deepEqual(store.dueReminders(4_999), []);
  assert.deepEqual(store.dueReminders(5_000).map(({ id }) => id), [once.id, daily.id]);

  store.fireReminder(once.id, 5_000);
  store.fireReminder(once.id, 5_000);
  store.fireReminder(daily.id, 5_000);
  assert.deepEqual(store.reminders(MANAGER), [{ ...daily, dueAt: 5_000 + 86_400_000 }]);
  assert.deepEqual(store.unannounced(MANAGER).map(({ event }) => event.kind), ["reminder", "reminder"]);
  assert.deepEqual(store.cancelReminder(MANAGER, daily.id), { ...daily, dueAt: 5_000 + 86_400_000 });
});

test("the manager's own working tree is recorded once per state", () => {
  const { store } = freshStore();
  assert.equal(store.recordOwnTree(MANAGER, 0, 3_000), false);
  assert.equal(store.recordOwnTree(MANAGER, 2, 3_100), true);
  assert.equal(store.recordOwnTree(MANAGER, 2, 3_200), false);
  assert.equal(store.recordOwnTree(MANAGER, 0, 3_300), true);
  assert.deepEqual(store.lastOwnTreeEvent(MANAGER), { at: 3_300, event: { kind: "coordinator-tree-clean" } });
});

function mergedOrNot(store: ReturnType<typeof freshStore>["store"]) {
  const pr: PrSnapshot = { forge: "github", number: 41, url: "https://github.com/acme/webhooks/pull/41", state: "merged", draft: false, review: "none", ci: "pass", headSha: "0123456789abcdef0123456789abcdef01234567", failedChecks: [], diff: null };
  return (merged: boolean): IssueView[] => issueViews(store.issues(MANAGER).map((issue) => ({ issue, holder: null, ended: null, accepted: null, openDecisions: [], finalCheck: null, verifierAsks: false, pr: merged && issue.id === "WEB-1" ? pr : null })));
}

function recorded(store: ReturnType<typeof freshStore>["store"], views: readonly IssueView[], at: number): string[] {
  store.recordUnblocked(MANAGER, views, at);
  return takeUnread(store, MANAGER, at).flatMap(({ event }) => (event.kind === "unblocked" ? [`${event.issueId} by ${event.by} ${event.closedAs}`] : []));
}

test("a relation knows its dependency's close from when it is written: kept through edits of the others, gone with it, and written afresh when added again", () => {
  const { store } = freshStore();
  const views = mergedOrNot(store);
  const [i1, i2] = [filedIssue(store, MANAGER, newIssue(), 2_000).id, filedIssue(store, MANAGER, newIssue(), 2_000).id];
  store.updateIssue(MANAGER, i2, { closed: { as: "canceled", at: 2_050 } }, { requireUnheld: false, closes: new Map(), at: 3_000 });
  const i3 = filedIssue(store, MANAGER, newIssue({ dependsOn: [i1] }), 2_100).id;

  store.updateIssue(MANAGER, i3, { dependsOn: { add: [i2], remove: [] } }, { requireUnheld: false, closes: closesOf(views(true)), at: 3_000 });
  assert.deepEqual(recorded(store, views(true), 3_000), ["WEB-3 by WEB-1 done"], "WEB-1 kept the close it knew, open");
  assert.deepEqual(recorded(store, views(true), 3_100), []);

  store.updateIssue(MANAGER, i3, { dependsOn: { add: [], remove: [i1] } }, { requireUnheld: false, closes: closesOf(views(false)), at: 3_000 });
  store.updateIssue(MANAGER, i3, { dependsOn: { add: [i1], remove: [] } }, { requireUnheld: false, closes: closesOf(views(false)), at: 3_000 });
  assert.deepEqual(recorded(store, views(true), 3_200), ["WEB-3 by WEB-1 done"], "added again while open, it knows nothing of its old close");
  store.updateIssue(MANAGER, i3, { dependsOn: { add: [], remove: [i1] } }, { requireUnheld: false, closes: closesOf(views(true)), at: 3_000 });
  store.updateIssue(MANAGER, i3, { dependsOn: { add: [i1], remove: [] } }, { requireUnheld: false, closes: closesOf(views(true)), at: 3_000 });
  assert.deepEqual(recorded(store, views(true), 3_300), [], "added again closed, it is no news");
});

test("an unblocked event that fails to be recorded takes what was learned back with it; the retry records it once", () => {
  const { db, store } = freshStore();
  const views = mergedOrNot(store);
  const i1 = filedIssue(store, MANAGER, newIssue(), 2_000).id;
  filedIssue(store, MANAGER, newIssue(), 2_000);
  filedIssue(store, MANAGER, newIssue({ dependsOn: [i1] }), 2_100);
  const known = () => db.prepare("SELECT issue_id, depends_on, known_close FROM issue_relations").all();
  const before = known();

  const allow = failWrites(db, "INSERT", "events");
  assert.throws(() => store.recordUnblocked(MANAGER, views(true), 3_000), /forced failure/);
  assert.deepEqual(known(), before);
  assert.deepEqual(store.unannounced(MANAGER), []);

  allow();
  assert.deepEqual(recorded(store, views(true), 3_100), ["WEB-3 by WEB-1 done"]);
  assert.deepEqual(recorded(store, views(true), 3_200), []);
});

function answered(text: string, at: number, source: AnswerSource = { kind: "feed" }): Outcome {
  return { kind: "answered", text, source, at };
}
