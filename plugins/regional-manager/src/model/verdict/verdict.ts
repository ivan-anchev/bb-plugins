import { z } from "zod";
import { modelRefSchema } from "../agent/execution.ts";
import { attachmentsSchema, storedAttachmentsSchema } from "../attachment.ts";
import { headline } from "../one-line.ts";
import type { Check, CheckSubject } from "./check.ts";
import { blockingDefectSchema, holds, severitySchema, MAX_FINDING_TITLE, triaged, triageSchema, type ReviewFinding, type Triaged } from "./review.ts";
import { checkoutProblems, checkoutSchema, NOT_CLEAN, type Checkout, type CheckoutRead } from "./checkout.ts";
import { ciVerdictSchema, prRef, type Ci, type CiVerdict, type PrNumber, type PrSnapshot } from "./pr.ts";

export const criterionResultSchema = z.enum(["pass", "fail", "unverifiable"]);
export type CriterionResult = z.infer<typeof criterionResultSchema>;

export const UNCHECKABLE_RULE =
  "A criterion you can't check as it is written, as when it names a step that hasn't happened yet, is unverifiable, with why as its evidence: never pass it on a nearby fact you could check.";

export const SHOWS_CHARS = 140;

const judgedCriterionSchema = z
  .object({ criterion: z.string(), result: criterionResultSchema, shows: z.string().min(1).optional(), evidence: z.string() })
  .transform(({ shows, ...judged }) => ({ ...judged, shows: shows ?? headline(judged.evidence, SHOWS_CHARS) }));

const verifierFindingShape = z.object({ severity: severitySchema, title: z.string().min(1), detail: z.string().min(1) });
export type VerifierFinding = z.output<typeof verifierFindingShape>;
const verifierFindingSchema = z.union([verifierFindingShape, z.string().min(1).transform(legacyFinding)]);

function legacyFinding(text: string): VerifierFinding {
  const named = /\b(must-fix|should-fix|nit)\b/i.exec(text)?.[1];
  return { severity: named === undefined ? "should-fix" : severitySchema.parse(named.toLowerCase()), title: headline(text, MAX_FINDING_TITLE), detail: text };
}

export const verifierFindingText = ({ title, severity, detail }: VerifierFinding, indent = ""): string => `${title} (${severity}): ${detail.replaceAll("\n", `\n${indent}`)}`;

const verifierThreadIdSchema = z.string().min(1);

const roundSchema = z.number().int().min(1);

const settledCiSchema = ciVerdictSchema.default({ kind: "none" });

const pendingSchema = z.object({ kind: z.literal("pending") });
const waitingForCiSchema = z.object({ kind: z.literal("waiting-for-ci") });
const sendingBackSchema = z.object({ kind: z.literal("sending-back"), round: roundSchema, ci: settledCiSchema });
const sentBackSchema = z.object({ kind: z.literal("sent-back"), round: roundSchema, ci: settledCiSchema });
const maybeSentBackSchema = z.object({ kind: z.literal("maybe-sent-back"), round: roundSchema, ci: settledCiSchema });
const checkedSchema = z.object({ kind: z.literal("checked"), refused: z.string().nullable(), ci: settledCiSchema });
const supersededSettlementSchema = z.object({ kind: z.literal("superseded") });
const settlementSchema = z.discriminatedUnion("kind", [
  pendingSchema,
  waitingForCiSchema,
  sendingBackSchema,
  sentBackSchema,
  maybeSentBackSchema,
  checkedSchema,
  supersededSettlementSchema,
]);

const returnedSchema = z.object({
  state: z.literal("returned"),
  at: z.number(),
  verifierThreadId: verifierThreadIdSchema,
  headSha: z.string(),
  checkout: checkoutSchema,
  criteria: z.array(judgedCriterionSchema).min(1),
  findings: z.array(verifierFindingSchema),
  blocking: z.array(blockingDefectSchema).default([]),
  triage: z.array(triageSchema).default([]),
  mustFixFails: z.boolean(),
  model: modelRefSchema,
  sameModel: z.boolean(),
  settlement: settlementSchema.default({ kind: "checked", refused: null, ci: { kind: "none" } }),
  attachments: storedAttachmentsSchema,
});

const pendingCheckoutSchema = checkoutSchema.nullable();
const queuedSchema = z.object({ state: z.literal("queued"), checkout: pendingCheckoutSchema });
const runningSchema = z.object({
  state: z.literal("running"),
  verifierThreadId: verifierThreadIdSchema,
  nudged: z.boolean(),
  declined: z.array(z.string()).default([]),
  checkout: pendingCheckoutSchema,
});
const couldNotRunSchema = z.object({ state: z.literal("could-not-run"), at: z.number(), verifierThreadId: verifierThreadIdSchema.nullable(), reason: z.string() });
const supersededSchema = z.object({ state: z.literal("superseded") });
const waivedSchema = z.object({ state: z.literal("waived") });

export const storedVerdictSchema = z.discriminatedUnion("state", [queuedSchema, runningSchema, returnedSchema, couldNotRunSchema, supersededSchema, waivedSchema]);
export type StoredVerdict = z.infer<typeof storedVerdictSchema>;

export type Verdict = Exclude<StoredVerdict, { state: "returned" }> | (Omit<Extract<StoredVerdict, { state: "returned" }>, "triage"> & { triage: Triaged[] });

export function withReview(verdict: StoredVerdict, findings: readonly ReviewFinding[]): Verdict {
  if (verdict.state !== "returned") return verdict;
  return { ...verdict, triage: triaged(findings, verdict.triage) };
}

const shownSettlementSchema = z.discriminatedUnion("kind", [
  pendingSchema,
  waitingForCiSchema,
  sendingBackSchema.omit({ round: true, ci: true }),
  sentBackSchema.omit({ round: true }),
  maybeSentBackSchema.omit({ round: true }),
  checkedSchema.omit({ refused: true }),
  supersededSettlementSchema,
]);

const shownReturnedSchema = returnedSchema.omit({ model: true, triage: true, mustFixFails: true, settlement: true, at: true }).extend({ settlement: shownSettlementSchema, attachments: attachmentsSchema });

export const shownVerdictSchema = z.discriminatedUnion("state", [
  queuedSchema.omit({ checkout: true }),
  runningSchema.omit({ checkout: true, nudged: true, declined: true }),
  shownReturnedSchema,
  couldNotRunSchema.omit({ at: true }),
  supersededSchema,
  waivedSchema,
]);
export type ShownVerdict = z.infer<typeof shownVerdictSchema>;

export const shownVerdict = (verdict: Verdict): ShownVerdict => shownVerdictSchema.parse(verdict);

export const outcomeSchema = z.enum(["pending", "waiting-for-ci", "pass", "fail", "could-not-run", "superseded", "unverified"]);
export type Outcome = z.infer<typeof outcomeSchema>;

export type FirstVerdict = Extract<Verdict, { state: "waived" | "queued" | "could-not-run" }>;

export function firstVerdict(verifies: boolean, read: CheckoutRead | null, at: number): FirstVerdict {
  if (!verifies) return { state: "waived" };
  if (read === null) return { state: "queued", checkout: null };
  if (read.kind === "unread") return { state: "could-not-run", at, verifierThreadId: null, reason: `bb's git plugin couldn't read the agent's commit and working tree as it handed off (${read.reason})` };
  return { state: "queued", checkout: read.checkout };
}

export function outcome(verdict: Verdict): Outcome {
  switch (verdict.state) {
    case "queued":
    case "running":
      return "pending";
    case "returned": {
      if (verdict.settlement.kind === "superseded") return "superseded";
      const ci = ciVerdictOf(verdict);
      if (ci !== null) return judge(verdict, ci);
      return verdict.settlement.kind === "waiting-for-ci" ? "waiting-for-ci" : "pending";
    }
    case "could-not-run":
      return "could-not-run";
    case "superseded":
      return "superseded";
    case "waived":
      return "unverified";
    default:
      return verdict satisfies never;
  }
}

export function checkInFlight({ verdict }: Pick<Check, "verdict">): boolean {
  const result = outcome(verdict);
  return result === "pending" || result === "waiting-for-ci";
}

type Returned = Extract<Verdict, { state: "returned" }>;

type EitherReturned = Extract<ShownVerdict, { state: "returned" }>;

export function judge(verdict: Returned, ci: Ci): "pass" | "fail" | "waiting-for-ci" {
  if (failureReasons(verdict, ci.kind === "waiting" ? null : ci).length > 0) return "fail";
  return ci.kind === "waiting" ? "waiting-for-ci" : "pass";
}

export type FailureReason =
  | { kind: "checkout" }
  | { kind: "criteria"; failed: number; of: number }
  | { kind: "must-fix"; count: number }
  | { kind: "defect"; count: number }
  | ({ kind: "ci" } & PrNumber);

export function failureReasons(verdict: Returned, ci: CiVerdict | null = ciVerdictOf(verdict)): FailureReason[] {
  const failed = verdict.criteria.filter((check) => check.result !== "pass").length;
  const mustFix = failingFindings(verdict).length;
  const reasons: FailureReason[] = [];
  if (failedCheckout(verdict) !== null) reasons.push({ kind: "checkout" });
  if (failed > 0) reasons.push({ kind: "criteria", failed, of: verdict.criteria.length });
  if (mustFix > 0) reasons.push({ kind: "must-fix", count: mustFix });
  if (verdict.blocking.length > 0) reasons.push({ kind: "defect", count: verdict.blocking.length });
  if (ci?.kind === "fail") reasons.push({ kind: "ci", forge: ci.forge, number: ci.number });
  return reasons;
}

export const firstFailure = (verdict: Verdict): FailureReason | null => (verdict.state === "returned" ? (failureReasons(verdict)[0] ?? null) : null);

export function failedOnReviewOnly(verdict: Verdict): boolean {
  if (verdict.state !== "returned" || outcome(verdict) !== "fail") return false;
  return failureReasons(verdict).every(({ kind }) => kind === "must-fix");
}

export const ciFailedAt = (subject: CheckSubject, pr: Pick<PrSnapshot, "headSha" | "ci"> | null): boolean =>
  subject.kind === "handoff" && pr !== null && pr.headSha === subject.headSha && pr.ci === "fail";

export type PrOfBranch = (branch: string) => PrSnapshot | null;

export const checkedPr = (subject: CheckSubject, prOf: PrOfBranch): PrSnapshot | null => (subject.kind === "handoff" && subject.branch !== null ? prOf(subject.branch) : null);

export const acceptableAsIs = ({ verdict, subject }: Pick<Check, "verdict" | "subject">, prOf: PrOfBranch): boolean =>
  failedOnReviewOnly(verdict) && !ciFailedAt(subject, checkedPr(subject, prOf));

export const failsVerdict = (finding: Triaged, mustFixFails: boolean): boolean =>
  finding.result === "anchored" || (mustFixFails && finding.result === "confirmed" && finding.severity === "must-fix");

const failingFindings = (verdict: Returned): Returned["triage"] => verdict.triage.filter((finding) => failsVerdict(finding, verdict.mustFixFails));

export function heldFindings(verdict: Returned): { failing: Returned["triage"]; others: Returned["triage"] } {
  const failing = failingFindings(verdict);
  return { failing, others: verdict.triage.filter((finding) => holds(finding) && !failing.includes(finding)) };
}

type ReasonBesidesCriteria = Exclude<FailureReason, { kind: "criteria" }>;

const besidesCriteria = (reason: FailureReason): reason is ReasonBesidesCriteria => reason.kind !== "criteria";

type Judged = CheckSubject["kind"];

export function failureText(reason: ReasonBesidesCriteria, judged: Judged): string {
  switch (reason.kind) {
    case "checkout":
      return judged === "handoff" ? NOT_CLEAN.toLowerCase() : "the verifier's worktree wasn't clean";
    case "must-fix":
      return reason.count === 1 ? "a must-fix review finding upheld" : `${reason.count} must-fix review findings upheld`;
    case "defect":
      return reason.count === 1 ? "a blocking defect the verifier found" : `${reason.count} blocking defects the verifier found`;
    case "ci":
      return `CI failed on ${prRef(reason)}`;
    default:
      return reason satisfies never;
  }
}

export function failureHeadline(verdict: Verdict): string {
  const first = firstFailure(verdict);
  if (first === null || first.kind === "criteria") return "✗ Failed verification";
  const words = failureText(first, "handoff");
  return `✗ ${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export const failurePhrases = (reasons: readonly FailureReason[], judged: Judged): string[] =>
  reasons.filter(besidesCriteria).map((reason) => failureText(reason, judged));

export function failedCheckout(verdict: EitherReturned): Checkout | null {
  const { headSha, checkout } = verdict;
  return checkoutProblems(headSha, checkout).length > 0 ? checkout : null;
}

export function ciVerdictOf(verdict: EitherReturned): CiVerdict | null {
  const { settlement } = verdict;
  switch (settlement.kind) {
    case "pending":
    case "waiting-for-ci":
    case "sending-back":
    case "superseded":
      return null;
    case "sent-back":
    case "maybe-sent-back":
    case "checked":
      return settlement.ci;
    default:
      return settlement satisfies never;
  }
}

export const isSettled = (verdict: EitherReturned): boolean => verdict.settlement.kind === "superseded" || ciVerdictOf(verdict) !== null;

export const wasSentBack = (verdict: Verdict): boolean => verdict.state === "returned" && verdict.settlement.kind === "sent-back";

export const mayHaveReachedAgent = (verdict: Verdict): boolean => verdict.state === "returned" && verdict.settlement.kind === "maybe-sent-back";
