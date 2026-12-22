import { z } from "zod";
import { agentIdSchema } from "../agent/agent.ts";
import { decisionIdSchema, type DecisionId } from "../decision.ts";
import { handoffBody, handoffBodySchema, handoffIdSchema, handoffStatusSchema, type Handoff, type HandoffId, type Handed } from "../agent/handoff.ts";
import { issueStatusSchema } from "../issue/status.ts";
import { checkIdSchema, type Check, type CheckId, type FinalCheck } from "../verdict/check.ts";
import { holds, reviewFindingSchema, reviewPending, storedStepsSchema, triageVariants, type Severity, type Triaged } from "../verdict/review.ts";
import { warrantsFollowUp } from "../verdict/rounds/follow-up.ts";
import { checkInFlight, criterionResultSchema, failsVerdict, firstFailure, outcome, outcomeSchema, shownVerdict, shownVerdictSchema, type Verdict } from "../verdict/verdict.ts";

export const roundKeySchema = z
  .string()
  .refine((key) => /^[hf]-/.test(key) && z.uuid().safeParse(key.slice(2)).success, "A round key is h- or f- and an id")
  .brand<"roundKey">();
export type RoundKey = z.infer<typeof roundKeySchema>;

export function roundTarget(key: RoundKey): { kind: "handoff"; handoffId: HandoffId } | { kind: "final"; checkId: CheckId } {
  const id = key.slice(2);
  return key.startsWith("h-") ? { kind: "handoff", handoffId: handoffIdSchema.parse(id) } : { kind: "final", checkId: checkIdSchema.parse(id) };
}

const stepSchema = z.object({ at: z.number(), moved: issueStatusSchema.nullable() });
export type Step = z.infer<typeof stepSchema>;

const judgedSchema = z.object({ criterion: z.string(), result: criterionResultSchema, shows: z.string() });
export type Judged = z.infer<typeof judgedSchema>;

export const roundSchema = z.object({
  key: roundKeySchema,
  number: z.number().int().min(1),
  handed: stepSchema,
  by: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("agent"), agentId: agentIdSchema, status: handoffStatusSchema, summary: z.string() }),
    z.object({ kind: z.literal("final"), defaultBranch: z.string() }),
  ]),
  review: z.discriminatedUnion("state", [
    z.object({ state: z.literal("none") }),
    z.object({ state: z.literal("pending") }),
    z.object({ state: z.literal("missed"), step: stepSchema }),
    z.object({ state: z.literal("reported"), step: stepSchema, findings: z.number().int(), held: z.number().int().nullable(), downgraded: z.number().int().nullable() }),
  ]),
  verdict: z
    .object({
      outcome: z.discriminatedUnion("kind", [z.object({ kind: z.literal("fail"), by: z.enum(["checkout", "criteria", "must-fix", "defect", "ci"]) }), z.object({ kind: outcomeSchema.exclude(["fail"]) })]),
      criteria: z.array(judgedSchema),
      fixRound: z.object({ round: z.number().int(), delivery: z.enum(["sent", "maybe"]) }).nullable(),
      step: stepSchema.nullable(),
      asked: decisionIdSchema.nullable(),
    })
    .nullable(),
  outcome: stepSchema.nullable(),
  inFlight: z.boolean(),
});
export type Round = z.infer<typeof roundSchema>;

const effectSchema = z.enum(["blocks", "follow-up", "nit", "rejected"]);
export type Effect = z.infer<typeof effectSchema>;

export const roundBodySchema = z.object({
  handoff: handoffBodySchema.nullable(),
  verdict: shownVerdictSchema.nullable(),
  findings: z.array(reviewFindingSchema.extend({ triage: triageVariants({ reason: z.string().min(1), effect: effectSchema }, storedStepsSchema).nullable() })),
  reviewMissed: z.string().nullable(),
});
export type RoundBody = z.infer<typeof roundBodySchema>;

export function roundOf({ handoff, check }: Handed, number: number, outcomeAt: number | null, asked: DecisionId | null): Round {
  return {
    key: roundKeySchema.parse(`h-${handoff.id}`),
    number,
    handed: stepAt(handoff.at),
    by: { kind: "agent", agentId: handoff.agentId, status: handoff.status, summary: handoff.summary },
    review: check === null ? { state: "none" } : reviewOf(check),
    verdict: check === null ? null : verdictOf(check.verdict, asked),
    outcome: check === null ? null : outcomeStep(check.verdict, outcomeAt),
    inFlight: check !== null && checkInFlight(check),
  };
}

export function finalRoundOf(check: FinalCheck, number: number, outcomeAt: number | null): Round {
  return {
    key: roundKeySchema.parse(`f-${check.id}`),
    number,
    handed: stepAt(check.at),
    by: { kind: "final", defaultBranch: check.subject.defaultBranch },
    review: { state: "none" },
    verdict: verdictOf(check.verdict, null),
    outcome: outcomeStep(check.verdict, outcomeAt),
    inFlight: checkInFlight(check),
  };
}

export function bodyOf(handoff: Handoff | null, check: Check | null): RoundBody {
  return {
    handoff: handoff === null ? null : handoffBody(handoff),
    verdict: check === null ? null : shownVerdict(check.verdict),
    findings: check === null ? [] : findingsOf(check),
    reviewMissed: check?.review.state === "missed" ? check.review.reason : null,
  };
}

type Score =
  | { kind: "judged"; passed: number; of: number }
  | { kind: "failed"; by: "criteria"; passed: number; of: number }
  | { kind: "failed"; by: "checkout" | "must-fix" | "defect" | "ci" }
  | { kind: "pending"; stage: "reviewing" | "verifying" | "ci" }
  | { kind: "unjudged"; outcome: "could-not-run" | "superseded" | "unverified" }
  | null;

export function scoreOf({ review, verdict }: Pick<Round, "review" | "verdict">): Score {
  if (verdict === null) return null;
  if (review.state === "pending") return { kind: "pending", stage: "reviewing" };
  const { outcome, criteria } = verdict;
  const passed = criteria.filter(({ result }) => result === "pass").length;
  if (outcome.kind === "fail" && outcome.by !== "criteria") return { kind: "failed", by: outcome.by };
  if (passed < criteria.length) return { kind: "failed", by: "criteria", passed, of: criteria.length };
  switch (outcome.kind) {
    case "fail":
      return { kind: "failed", by: "criteria", passed, of: criteria.length };
    case "pass":
      return { kind: "judged", passed, of: criteria.length };
    case "could-not-run":
    case "superseded":
    case "unverified":
      return { kind: "unjudged", outcome: outcome.kind };
    case "pending":
      return { kind: "pending", stage: "verifying" };
    case "waiting-for-ci":
      return { kind: "pending", stage: "ci" };
    default:
      outcome satisfies never;
      return null;
  }
}

function reviewOf({ review, verdict }: Check): Round["review"] {
  switch (review.state) {
    case "none":
      return { state: "none" };
    case "queued":
    case "running":
      return reviewPending({ review, verdict }) ? { state: "pending" } : { state: "none" };
    case "missed":
      return { state: "missed", step: stepAt(review.at) };
    case "reported":
      return { state: "reported", step: stepAt(review.at), findings: review.findings.length, ...heldOf(verdict) };
    default:
      return review satisfies never;
  }
}

function heldOf(verdict: Verdict): Pick<Extract<Round["review"], { state: "reported" }>, "held" | "downgraded"> {
  if (verdict.state !== "returned") return { held: null, downgraded: null };
  return { held: verdict.triage.filter(holds).length, downgraded: verdict.triage.filter(({ result }) => result === "downgraded").length };
}

function verdictOf(verdict: Verdict, asked: DecisionId | null): Round["verdict"] {
  switch (verdict.state) {
    case "returned":
      return { outcome: outcomeOf(verdict), criteria: verdict.criteria.map(({ criterion, result, shows }) => ({ criterion, result, shows })), fixRound: fixRoundOf(verdict), step: stepAt(verdict.at), asked };
    case "could-not-run":
      return { outcome: outcomeOf(verdict), criteria: [], fixRound: null, step: stepAt(verdict.at), asked: null };
    case "queued":
    case "running":
    case "superseded":
    case "waived":
      return { outcome: outcomeOf(verdict), criteria: [], fixRound: null, step: null, asked: null };
    default:
      return verdict satisfies never;
  }
}

function outcomeOf(verdict: Verdict): NonNullable<Round["verdict"]>["outcome"] {
  const result = outcome(verdict);
  if (result !== "fail") return { kind: result };
  return { kind: "fail", by: firstFailure(verdict)?.kind ?? "criteria" };
}

function fixRoundOf({ settlement }: Extract<Verdict, { state: "returned" }>): NonNullable<Round["verdict"]>["fixRound"] {
  switch (settlement.kind) {
    case "sent-back":
      return { round: settlement.round, delivery: "sent" };
    case "maybe-sent-back":
      return { round: settlement.round, delivery: "maybe" };
    case "sending-back":
    case "pending":
    case "waiting-for-ci":
    case "checked":
    case "superseded":
      return null;
    default:
      return settlement satisfies never;
  }
}

const outcomeStep = (verdict: Verdict, at: number | null): Step | null => (verdict.state === "returned" && at !== null ? stepAt(at) : null);

const stepAt = (at: number): Step => ({ at, moved: null });

function findingsOf({ review, verdict }: Check): RoundBody["findings"] {
  if (verdict.state === "returned") {
    return verdict.triage.map((finding) => {
      const { title, file, line, severity, claim, origin, ...triage } = finding;
      return { title, file, line, severity, claim, origin, triage: { ...triage, effect: effectOf(finding, verdict.mustFixFails) } };
    });
  }
  return review.state === "reported" ? review.findings.map((finding) => ({ ...finding, triage: null })) : [];
}

function effectOf(finding: Triaged, mustFixFails: boolean): Effect {
  if (failsVerdict(finding, mustFixFails)) return "blocks";
  if (!holds(finding)) return "rejected";
  return warrantsFollowUp(finding) ? "follow-up" : "nit";
}

export const ownEffect = (severity: Severity): Effect => (severity === "nit" ? "nit" : "follow-up");
