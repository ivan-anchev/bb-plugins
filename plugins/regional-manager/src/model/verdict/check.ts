import { z } from "zod";
import { agentIdSchema, type Agent } from "../agent/agent.ts";
import type { Execution } from "../agent/execution.ts";
import { commitSchema, currencyOf, handoffIdSchema, isJudged, type GivenHandoff, type Handed } from "../agent/handoff.ts";
import { issueIdSchema, type DoneCriteria, type IssueId } from "../issue/issue.ts";
import type { CoordinatorId } from "../role.ts";
import type { Review } from "./review.ts";
import { checkoutProblems, type Checkout, type CheckoutRead } from "./checkout.ts";
import { outcome, type Outcome, type StoredVerdict, type Verdict } from "./verdict.ts";

export const checkIdSchema = z.uuid().brand<"checkId">();
export type CheckId = z.infer<typeof checkIdSchema>;

const finalSubjectSchema = z.object({ kind: z.literal("final"), defaultBranch: z.string().min(1), merged: z.array(issueIdSchema) });

export const checkSubjectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("handoff"), agentId: agentIdSchema, handoffId: handoffIdSchema, headSha: commitSchema, prUrl: z.string().nullable(), branch: z.string().nullable() }),
  finalSubjectSchema,
]);
export type CheckSubject = z.infer<typeof checkSubjectSchema>;

export type Check = {
  id: CheckId;
  coordinatorId: CoordinatorId;
  issueId: IssueId;
  at: number;
  criteria: DoneCriteria;
  verifier: Execution | null;
  reviewer: Execution | null;
  subject: CheckSubject;
  review: Review;
  verdict: Verdict;
  followUpId: IssueId | null;
  acceptedAt: number | null;
};

export type StoredCheck = Omit<Check, "verdict"> & { verdict: StoredVerdict };

export type FinalCheck = Check & { subject: z.infer<typeof finalSubjectSchema> };

export type HandoffCheck = Check & { subject: Extract<CheckSubject, { kind: "handoff" }> };

export function checkedAgents<A extends Pick<Agent, "id" | "issueId">>({ subject }: Pick<Check, "subject">, agents: readonly A[]): A[] {
  switch (subject.kind) {
    case "handoff":
      return agents.filter(({ id }) => id === subject.agentId);
    case "final":
      return agents.filter(({ issueId }) => subject.merged.includes(issueId));
    default:
      return subject satisfies never;
  }
}

const STANDING_OUTCOMES: ReadonlySet<Outcome> = new Set(["pending", "waiting-for-ci", "pass"]);

export type Repeated = { headSha: string; check: Check };

export function repeatedCheck(latest: Handed | null, given: GivenHandoff, now: CheckoutRead): Repeated | null {
  if (latest === null || latest.check === null || given.status !== "done" || given.delivery.kind !== "commit") return null;
  const { handoff, check } = latest;
  const { headSha } = given.delivery;
  if (!isJudged(handoff) || handoff.delivery.headSha !== headSha || currencyOf(handoff, given.turnSeq) === "ended") return null;
  if (!STANDING_OUTCOMES.has(outcome(check.verdict)) && check.acceptedAt === null) return null;
  return cleanAt(headSha, judgedTree(check.verdict)) && cleanAt(headSha, now.kind === "read" ? now.checkout : null) ? { headSha, check } : null;
}

const cleanAt = (headSha: string, checkout: Checkout | null): boolean => checkout !== null && checkoutProblems(headSha, checkout).length === 0;

function judgedTree(verdict: Verdict): Checkout | null {
  switch (verdict.state) {
    case "queued":
    case "running":
    case "returned":
      return verdict.checkout;
    case "could-not-run":
    case "superseded":
    case "waived":
      return null;
    default:
      return verdict satisfies never;
  }
}
