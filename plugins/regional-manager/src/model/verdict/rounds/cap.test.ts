import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { agentIdSchema } from "../../agent/agent.ts";
import { handoffIdSchema } from "../../agent/handoff.ts";
import { decisionIdSchema, type Decision, type Option } from "../../decision.ts";
import { issueIdSchema } from "../../issue/issue.ts";
import { coordinatorIdSchema } from "../../role.ts";
import { checkIdSchema, type Check, type CheckSubject } from "../check.ts";
import type { Verdict } from "../verdict.ts";
import { CAP_OPTIONS, capChoice } from "./cap-choice.ts";
import { capAccepts, capAsks, capLock, countedFailures, mayGoBack, stillWaits, type CapQuestion } from "./cap.ts";

const ISSUE = issueIdSchema.parse("WEB-1");
const A1 = agentIdSchema.parse("a1");
const A2 = agentIdSchema.parse("a2");
const SHA = "a".repeat(40);

type Settlement = Extract<Verdict, { state: "returned" }>["settlement"];
const CHECKED: Settlement = { kind: "checked", refused: null, ci: { kind: "none" } };

/** A verdict its verifier returned, settled as `settlement`, failing one of two criteria or passing both. */
const returned = (passed: boolean, settlement: Settlement = CHECKED): Verdict => ({
  state: "returned",
  attachments: [],
  at: 5_000,
  verifierThreadId: "thr_v",
  headSha: SHA,
  checkout: { headSha: SHA, changedFiles: [], changedFileCount: 0 },
  criteria: [
    { criterion: "npm test passes", result: "pass", shows: "Ran it.", evidence: "ok" },
    { criterion: "npm run lint passes", result: passed ? "pass" : "fail", shows: "Ran it.", evidence: passed ? "ok" : "2 errors" },
  ],
  findings: [],
  blocking: [],
  triage: [],
  mustFixFails: true,
  model: { providerId: "codex", model: "gpt-default" },
  sameModel: false,
  settlement,
});
const FAILED = returned(false);

const handoffBy = (agentId: typeof A1): CheckSubject => ({ kind: "handoff", agentId, handoffId: handoffIdSchema.parse(randomUUID()), headSha: SHA, prUrl: null, branch: null });

/** One entry of an issue's record: a check of `subject` with this verdict, as the store reads it. */
function handed(verdict: Verdict, subject: CheckSubject = handoffBy(A1)): { check: Check } {
  return {
    check: {
      id: checkIdSchema.parse(randomUUID()),
      coordinatorId: coordinatorIdSchema.parse("6f1c2a52-6b8e-4c43-9a51-1d6a3c0b7e10"),
      issueId: ISSUE,
      at: 3_000,
      criteria: ["npm test passes", "npm run lint passes"],
      verifier: null,
      reviewer: null,
      subject,
      review: { state: "none" },
      verdict,
      followUpId: null,
      acceptedAt: null,
    },
  };
}

/** A cap question about WEB-1, asked at `cap` with the options questions had before the merge choice, answered "One more round" or not. */
const question = (n: number, cap: number, answered: boolean): CapQuestion => ({
  id: decisionIdSchema.parse(`d${n}`),
  issueId: ISSUE,
  question: "Anything",
  context: null,
  details: null,
  options: [{ label: "One more round", details: null }, { label: "Cancel it", details: null }],
  recommended: null,
  askedAt: 6_000,
  outcome: answered ? { kind: "answered", text: "One more round", source: { kind: "feed" }, at: 7_000 } : null,
  cap,
});

/** A cap question about WEB-1, asked at `cap` with `options` (today's by default), answered `text`, or unanswered (null). */
const answeredAs = (n: number, cap: number, text: string | null, options: readonly Option[] = CAP_OPTIONS): CapQuestion => ({
  ...question(n, cap, false),
  options: [...options],
  outcome: text === null ? null : { kind: "answered", text, source: { kind: "feed" }, at: 7_000 },
});

/** The options questions offered while the cap's first choice was to merge as is. */
const MERGE_ERA = labelled("Merge as is, file follow-ups", "One more round", "Cancel the issue");

/** Options with these labels and no details, as every cap question offers them. */
function labelled(...labels: string[]): Option[] {
  return labels.map((label) => ({ label, details: null }));
}

/** What settling one more failure on this record asks at (null: nothing), as the settle transaction counts it, the failure included. */
const asksAfter = (record: readonly { check: Check | null }[], questions: readonly CapQuestion[]): number | null => capAsks(countedFailures([...record, handed(FAILED)]).length, questions);

test("three failed handoff verdicts across two agents ask at 3, and nothing before; a handover doesn't reset the count", () => {
  const first = [handed(FAILED, handoffBy(A1)), handed(returned(false, { kind: "sent-back", round: 1, ci: { kind: "none" } }), handoffBy(A1))];
  assert.equal(capAsks(countedFailures(first.slice(0, 1)).length, []), null, "one failure asks nothing");
  assert.equal(capAsks(countedFailures(first).length, []), null, "two failures, one of them sent back, ask nothing");
  const third = [...first, handed(FAILED, handoffBy(A2))];
  assert.equal(countedFailures(third).length, 3);
  assert.equal(capAsks(countedFailures(third).length, []), 3, "the third, by a fresh agent, asks at 3");
  assert.equal(mayGoBack(3, []), false, "and it goes back to nobody");
  assert.equal(mayGoBack(2, []), true, "while the second may");
});

test("could-not-run, superseded, final, passed and still-pending checks don't count; a blocked handoff with no check doesn't either", () => {
  const record = [
    handed(FAILED),
    handed({ state: "could-not-run", at: 5_000, verifierThreadId: null, reason: "bb did not start a verifier" }),
    handed({ state: "superseded" }),
    handed(returned(false, { kind: "superseded" })),
    handed(FAILED, { kind: "final", defaultBranch: "main", merged: [] }),
    handed(returned(true)),
    handed(returned(false, { kind: "pending" })),
    handed({ state: "waived" }),
    { check: null },
    handed(FAILED, handoffBy(A2)),
  ];
  assert.deepEqual(countedFailures(record).map(({ id }) => id), [record[0]?.check?.id, record[9]?.check?.id]);
  assert.equal(asksAfter(record, []), 3, "the next failure is the third");
});

test("nothing asks while a cap question is open, and a failure then goes back to nobody", () => {
  const atCap = [handed(FAILED), handed(FAILED), handed(FAILED)];
  assert.equal(asksAfter(atCap, [question(1, 3, false)]), null);
  assert.equal(mayGoBack(4, [question(1, 3, false)]), false, "nothing goes back while it is open");
  assert.equal(asksAfter(atCap, [question(1, 3, true), question(2, 4, false)]), null, "nor while a later one is");
});

test("an answered question at 3 makes the 4th failure ask, at 4; once that is answered, the 5th asks at 5", () => {
  const atCap = [handed(FAILED), handed(FAILED), handed(FAILED)];
  assert.equal(asksAfter(atCap, [question(1, 3, true)]), 4);
  assert.equal(asksAfter([...atCap, handed(FAILED)], [question(1, 3, true), question(2, 4, true)]), 5);
  assert.equal(capAsks(3, [question(1, 3, true)]), null, "the failure it was asked at never asks again");
});

test("an issue five failures deep with no question, as one failing before the cap existed, asks at its 6th", () => {
  const before = Array.from({ length: 5 }, () => handed(FAILED));
  assert.equal(asksAfter(before, []), 6);
});

test("an unanswered cap question locks its issue only while the issue is open, and waits for the user only then", () => {
  const open = question(1, 3, false);
  assert.equal(capLock([question(1, 3, true), open], false)?.id, "d1");
  assert.equal(capLock([open], true), null, "a closed issue, as by a merge or a cancel, is locked by nothing");
  assert.equal(capLock([question(1, 3, true)], false), null, "an answered one locks nothing");
  const asked: Decision = { ...open, cap: null };
  assert.deepEqual(
    [stillWaits(open, false), stillWaits(open, true), stillWaits(asked, true), stillWaits(question(1, 3, true), false)],
    [true, false, true, false],
    "a cap question leaves once its issue closes; the manager's own question on a closed issue still waits; an answered one never does",
  );
});

test("the latest answer at the cap lets the manager accept as is when it chose Accept as is, an earlier question's Merge as is, or is in the user's own words", () => {
  assert.equal(capAccepts([answeredAs(1, 3, "Accept as is, file follow-ups")]), true, "Accept as is");
  assert.equal(capAccepts([answeredAs(1, 3, "Merge as is, file follow-ups", MERGE_ERA)]), true, "a stored Merge as is reads as an accept");
  assert.equal(capAccepts([answeredAs(1, 3, "No more rounds, move it to In review")]), true, "their own words, which the manager reads");
  assert.equal(capAccepts([answeredAs(1, 3, "One more round")]), false, "One more round");
  assert.equal(capAccepts([answeredAs(1, 3, "Cancel the issue")]), false, "Cancel the issue");
  assert.equal(capAccepts([answeredAs(1, 3, null)]), false, "an unanswered question");
  assert.equal(capAccepts([]), false, "no question at all");
  assert.equal(capAccepts([answeredAs(1, 3, "Accept as is, file follow-ups"), answeredAs(2, 4, null)]), false, "only the latest question's answer counts");
});

test("any answer at the cap allows one more round: the next failure asks again, and goes back to nobody", () => {
  for (const text of ["Accept as is, file follow-ups", "One more round", "Cancel the issue", "Ship it after lunch"]) {
    const answered = [answeredAs(1, 3, text)];
    assert.deepEqual([capAsks(4, answered), mayGoBack(4, answered)], [4, false], `after "${text}", the next failure asks again`);
  }
});

test("an answer reads as the choice of the option it names, only when its question offered that option; any other answer is in the user's own words", () => {
  const earlier = labelled("One more round", "Cancel it");
  const chosen = (options: Option[], text: string) => capChoice({ options, outcome: { kind: "answered", text, source: { kind: "feed" }, at: 7_000 } });
  assert.deepEqual(
    [chosen(CAP_OPTIONS, "Accept as is, file follow-ups"), chosen(CAP_OPTIONS, "One more round"), chosen(CAP_OPTIONS, "Cancel the issue"), chosen(CAP_OPTIONS, "Accept it, but fix the cap first")],
    ["accept", "round", "cancel", null],
  );
  assert.deepEqual(
    [chosen(earlier, "Cancel it"), chosen(MERGE_ERA, "Merge as is, file follow-ups"), chosen(earlier, "Merge as is, file follow-ups"), chosen(CAP_OPTIONS, "Cancel it")],
    ["cancel", "accept", null, null],
    "an earlier question's Cancel it still cancels and its Merge as is accepts; an option it never offered is the user's own words",
  );
  assert.equal(capChoice({ options: CAP_OPTIONS, outcome: null }), null, "an unanswered question chose nothing");
});
