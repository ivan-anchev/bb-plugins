import assert from "node:assert/strict";
import { test } from "node:test";
import { agentIdSchema } from "../../agent/agent.ts";
import { handoffIdSchema } from "../../agent/handoff.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import type { PrSnapshot } from "../pr.ts";
import type { BlockingDefect, Triaged } from "../review.ts";
import type { Verdict } from "../verdict.ts";
import { followUpPlan, leftoversOf, onlyNits, unfiledAtMerge, unmetOf, type Filing } from "./follow-up.ts";
import type { Check } from "../check.ts";

const ORIGIN = issueIdSchema.parse("WEB-4");
const SHA = "a".repeat(40);

const PLACE = { file: "src/retry.ts", line: 42, origin: "new" } as const;

const nit: Triaged = { title: "Name the constant", ...PLACE, severity: "nit", claim: "Name the constant.", result: "confirmed", reason: "It reads better." };
const shouldFix: Triaged = { title: "Log the retry", ...PLACE, severity: "should-fix", claim: "Log the retry.", result: "confirmed", reason: "Nobody sees a retry." };
const downgraded: Triaged = { title: "The backoff never caps", ...PLACE, severity: "must-fix", claim: "The backoff never caps.", result: "downgraded", to: "should-fix", reason: "No criterion names a cap." };
const downgradedShouldFix: Triaged = { title: "Split the module", ...PLACE, severity: "should-fix", claim: "Split the module.", result: "downgraded", to: "nit", reason: "Taste." };

test("leftovers that are all nits plan no follow-up, a should-fix downgraded to a nit included", () => {
  assert.equal(followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [{ round: 1, leftovers: [nit, downgradedShouldFix], own: [] }], { when: "passed" }), null);
  assert.equal(followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [], { when: "passed" }), null);
});

test("a confirmed should-fix plans one top-level Backlog build issue depending on its origin, with no done-criteria, that lists the nits too", () => {
  const plan = followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [{ round: 2, leftovers: [nit, shouldFix], own: [] }], { when: "passed" });
  assert.ok(plan !== null);
  assert.deepEqual({ ...plan, brief: null, description: null }, {
    kind: "build",
    title: "Follow-ups from WEB-4: Add retries",
    description: null,
    brief: null,
    doneCriteria: [],
    verifier: null,
    reviewer: null,
    jira: null,
    rest: "backlog",
    parentId: null,
    dependsOn: [ORIGIN],
  });
  assert.match(plan.brief ?? "", /check that each still holds/);
  assert.equal(
    plan.description,
    "2 review findings held without blocking WEB-4 when it passed. Its brief lists each, with its round and the verifier's reason: check each still holds first. Plan this issue's done-criteria before an agent starts.",
  );
  assert.match(plan.brief ?? "", /- Round 2: Name the constant\n {2}`src\/retry.ts:42` \(nit\): Name the constant\.\n {2}The verifier: Confirmed\. It reads better\./);
  assert.match(plan.brief ?? "", /- Round 2: Log the retry\n {2}`src\/retry.ts:42` \(should-fix\): Log the retry\.\n {2}The verifier: Confirmed\. Nobody sees a retry\./);
});

test("a downgraded must-fix plans one, naming the severity it was downgraded to and the verifier's reason", () => {
  const plan = followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [{ round: 1, leftovers: [downgraded], own: [] }], { when: "passed" });
  assert.match(plan?.brief ?? "", /- Round 1: The backoff never caps\n {2}`src\/retry.ts:42` \(must-fix\): The backoff never caps\.\n {2}The verifier: Downgraded to should-fix\. No criterion names a cap\./);
});

test("a finding two rounds held is listed once, with the latest round that held it", () => {
  const plan = followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [
    { round: 1, leftovers: [shouldFix, nit], own: [] },
    { round: 3, leftovers: [{ ...shouldFix, reason: "Still no log." }], own: [] },
  ], { when: "passed" });
  const brief = plan?.brief ?? "";
  assert.equal(brief.split("Log the retry.").length - 1, 1);
  assert.match(brief, /- Round 3: Log the retry\n {2}`src\/retry.ts:42` \(should-fix\): Log the retry\.\n {2}The verifier: Confirmed\. Still no log\./);
  assert.match(brief, /- Round 1: Name the constant\n {2}`src\/retry.ts:42` \(nit\): Name the constant\./);
});

test("a follow-up of a follow-up is titled after the first origin, and depends on its own", () => {
  const second = issueIdSchema.parse("WEB-9");
  const plan = followUpPlan(second, { id: ORIGIN, title: "Add retries" }, [{ round: 1, leftovers: [shouldFix], own: [] }], { when: "passed" });
  assert.equal(plan?.title, "Follow-ups from WEB-4: Add retries");
  assert.deepEqual(plan?.dependsOn, [second]);
  assert.match(plan?.brief ?? "", /The reviews and verifiers of WEB-9 held/);
});

test("a should-fix an earlier round held still files when a later round holds the same finding only as a nit, listed once from the later round", () => {
  const asNit: Triaged = { ...shouldFix, result: "downgraded", to: "nit", reason: "A later look: only taste." };
  const plan = followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [
    { round: 1, leftovers: [shouldFix], own: [] },
    { round: 2, leftovers: [asNit], own: [] },
  ], { when: "passed" });
  assert.ok(plan !== null, "round 1's should-fix qualifies");
  assert.equal((plan.brief ?? "").split("Log the retry.").length - 1, 1);
  assert.match(plan.brief ?? "", /- Round 2: Log the retry\n {2}`src\/retry.ts:42` \(should-fix\): Log the retry\.\n {2}The verifier: Downgraded to nit\. A later look: only taste\./);
});

test("a title past the 80 characters an issue's title holds is cut with an ellipsis", () => {
  const plan = followUpPlan(ORIGIN, { id: ORIGIN, title: "Retry failed webhook deliveries with exponential backoff and a cap on attempts" }, [{ round: 1, leftovers: [shouldFix], own: [] }], { when: "passed" });
  assert.equal(plan?.title, "Follow-ups from WEB-4: Retry failed webhook deliveries with exponential backoff…");
  assert.equal(plan?.title.length, 80);
});

test("a check's leftovers are what it held without failing it: an anchored must-fix and a rejected finding are not, and an unreturned verdict has none", () => {
  const anchored: Triaged = { title: "Retries drop the payload", ...PLACE, severity: "must-fix", claim: "Retries drop the payload.", result: "anchored", anchor: "criterion", steps: null, reason: "Criterion 2 fails." };
  const rejected: Triaged = { title: "Use a queue", ...PLACE, severity: "should-fix", claim: "Use a queue.", result: "rejected", reason: "Out of scope." };
  const verdict: Verdict = {
    state: "returned",
    attachments: [],
    at: 5_000,
    verifierThreadId: "thr_v",
    headSha: SHA,
    checkout: { headSha: SHA, changedFiles: [], changedFileCount: 0 },
    criteria: [{ criterion: "npm test passes", result: "pass", shows: "Ran it.", evidence: "ok" }],
    blocking: [],
    findings: [],
    triage: [anchored, shouldFix, rejected, downgraded, nit],
    mustFixFails: true,
    model: { providerId: "codex", model: "gpt-default" },
    sameModel: false,
    settlement: { kind: "checked", refused: null, ci: { kind: "none" } },
  };
  assert.deepEqual(leftoversOf({ verdict, acceptedAt: null }), [shouldFix, downgraded, nit]);
  assert.deepEqual(leftoversOf({ verdict: { state: "queued", checkout: null }, acceptedAt: null }), []);
});

/** A returned verdict on one criterion, `result`, triaging `triage`, settled as checked. */
const verdictOf = (result: "pass" | "fail", triage: Triaged[]): Extract<Verdict, { state: "returned" }> => ({
  state: "returned",
  attachments: [],
  at: 5_000,
  verifierThreadId: "thr_v",
  headSha: SHA,
  checkout: { headSha: SHA, changedFiles: [], changedFileCount: 0 },
  criteria: [{ criterion: "npm test passes", result, shows: "Ran it.", evidence: "ok" }],
  blocking: [],
  findings: [],
  triage,
  mustFixFails: true,
  model: { providerId: "codex", model: "gpt-default" },
  sameModel: false,
  settlement: { kind: "checked", refused: null, ci: { kind: "none" } },
});
const HANDOFF: Check["subject"] = { kind: "handoff", agentId: agentIdSchema.parse("a1"), handoffId: handoffIdSchema.parse("0b0e8f3e-8b2a-4c5f-9d0e-2f6a1c3b4d5e"), headSha: SHA, prUrl: null, branch: null };
const round = (verdict: Verdict, followUpId: Check["followUpId"] = null) => ({ subject: HANDOFF, verdict, followUpId, acceptedAt: null });
const anchored: Triaged = { title: "Retries drop the payload", ...PLACE, severity: "must-fix", claim: "Retries drop the payload.", result: "anchored", anchor: "criterion", steps: null, reason: "Criterion 2 fails." };

test("a merge leaves unfiled every uncollected round's leftovers, and the findings that failed the latest verdict when nothing fixed them", () => {
  assert.deepEqual(unfiledAtMerge([round(verdictOf("fail", [anchored]))]), [anchored], "a held blocker of the latest, failed verdict");
  assert.deepEqual(unfiledAtMerge([round(verdictOf("fail", [anchored, nit])), round(verdictOf("pass", [shouldFix]))]), [nit, shouldFix], "a later pass fixed the blocker; the leftovers of both rounds stay");
  assert.deepEqual(unfiledAtMerge([round(verdictOf("fail", [anchored, nit]), issueIdSchema.parse("WEB-9")), round(verdictOf("pass", []), issueIdSchema.parse("WEB-9"))]), [], "a follow-up collected them");
  const unsettled: Verdict = { ...verdictOf("pass", [anchored, nit]), settlement: { kind: "pending" } };
  assert.deepEqual(unfiledAtMerge([round(unsettled)]), [nit, anchored], "a verdict returned and still to settle counts as its settling will");
});

test("only nits is every leftover a nit as triaged: a should-fix downgraded to a nit counts as one, a downgraded must-fix never does", () => {
  assert.equal(onlyNits([nit, downgradedShouldFix]), true);
  assert.equal(onlyNits([nit, downgraded]), false);
  assert.equal(onlyNits([]), true);
});

const defect: BlockingDefect = { title: "Retries drop the payload", claim: "A retried delivery sends an empty body.", anchor: "bug", steps: ["Send a webhook", "Fail its first delivery"] };

/** The filing of round 3's accept, its verdict `verdict`. */
const acceptedAs = (verdict: Extract<Verdict, { state: "returned" }>): Filing => ({ when: "accepted", unmet: unmetOf({ subject: HANDOFF, verdict }, 3, () => null) });

/** The follow-up plan of an accept of `verdict`, round 3 holding its triage as leftovers. */
const acceptPlan = (verdict: Extract<Verdict, { state: "returned" }>) =>
  followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [{ round: 3, leftovers: leftoversOf({ verdict, acceptedAt: 9_000 }), own: [] }], acceptedAs(verdict));

test("an accepted check with one blocking defect plans a follow-up whose brief names that defect's title and claim, once", () => {
  const plan = acceptPlan({ ...verdictOf("pass", []), blocking: [defect, { ...defect }] });
  assert.ok(plan !== null, "a blocking defect alone files one");
  assert.equal(plan.description, "A blocking defect left open when WEB-4 was accepted as it is. Its brief lists each, with its round and the verifier's reason: check each still holds first. Plan this issue's done-criteria before an agent starts.");
  assert.match(plan.brief ?? "", /- Retries drop the payload \(blocks, .*\): A retried delivery sends an empty body\./);
  assert.equal((plan.brief ?? "").split("A retried delivery sends an empty body.").length - 1, 1, "listed once");
});

test("an accepted check with one failed criterion plans a follow-up whose brief names that criterion and the verifier's reason", () => {
  const failed = verdictOf("fail", []);
  const plan = acceptPlan({ ...failed, criteria: [{ criterion: "npm run lint passes", result: "fail", shows: "Lint found 2 errors in retry.ts.", evidence: "npm run lint: 2 errors" }] });
  assert.ok(plan !== null, "a failed criterion alone files one");
  assert.match(plan.description, /^A failed criterion left open when WEB-4 was accepted as it is\./);
  assert.match(plan.brief ?? "", /- Criterion: npm run lint passes \(failed\)\n {2}The verifier: Lint found 2 errors in retry\.ts\.\n {2}npm run lint: 2 errors/);
});

test("an accepted check that failed CI plans a follow-up naming the pull request and its failed checks, with its must-fix findings", () => {
  const plan = acceptPlan({ ...verdictOf("pass", [anchored]), settlement: { kind: "checked", refused: null, ci: { kind: "fail", forge: "github", number: 41, failedChecks: ["lint", "test (22)"] } } });
  assert.equal(plan?.description.startsWith("A CI failure and a review finding left open when WEB-4 was accepted as it is."), true, plan?.description);
  assert.match(plan?.brief ?? "", /- CI failed on #41: `lint`, `test \(22\)`\./);
  assert.match(plan?.brief ?? "", /- Round 3: Retries drop the payload\n {2}`src\/retry.ts:42` \(must-fix\)/);
});

test("an accept that leaves only nits open, every criterion passing with no defect or CI failure, plans none", () => {
  assert.equal(acceptPlan(verdictOf("pass", [nit])), null);
});

test("no accepted follow-up claims every criterion passed", () => {
  const plans = [acceptPlan({ ...verdictOf("pass", []), blocking: [defect] }), acceptPlan(verdictOf("fail", [])), acceptPlan(verdictOf("pass", [anchored]))];
  for (const plan of plans) {
    assert.ok(plan !== null);
    assert.doesNotMatch(`${plan.description}\n${plan.brief}`, /every criterion passing/);
  }
});

test("an accepted check whose verdict settled before CI lists the CI failure its pull request shows on the checked commit, and not one on another commit", () => {
  const subject: Check["subject"] = { ...HANDOFF, branch: "bb/thr_1" };
  const verdict = verdictOf("fail", []);
  const snapshot: PrSnapshot = { forge: "github", number: 41, url: "https://github.com/acme/webhooks/pull/41", state: "open", draft: false, review: "none", ci: "fail", headSha: SHA, failedChecks: ["late-test"] };
  const planOf = (headSha: string) =>
    followUpPlan(ORIGIN, { id: ORIGIN, title: "Add retries" }, [], { when: "accepted", unmet: unmetOf({ subject, verdict }, 3, (branch) => (branch === "bb/thr_1" ? { ...snapshot, headSha } : null)) });
  assert.match(planOf(SHA)?.brief ?? "", /- CI failed on #41: `late-test`\./);
  assert.match(planOf(SHA)?.description ?? "", /^A failed criterion and a CI failure left open/);
  const later = planOf("b".repeat(40));
  assert.ok(later !== null, "the failed criterion alone still files one");
  assert.match(later.brief ?? "", /- Criterion: npm test passes \(failed\)/, "it lists the failed criterion");
  assert.doesNotMatch(later.brief ?? "", /CI failed/, "a failure on a later commit isn't the accepted one's");
});
