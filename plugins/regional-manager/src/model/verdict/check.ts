// A check: one verifier's job on an issue, and its verdict; for a done handoff, the review read before it. What a check judges is its subject: an
// agent's done handoff of a verified kind, or a build parent's final check on the default branch,
// stored in the same JSON column. One state machine judges both; the subject says where the
// commit and the tree are read, which commit is judged, and whether a fix round exists.
import { z } from "zod";
import { agentIdSchema, type Agent } from "../agent/agent.ts";
import type { Execution } from "../agent/execution.ts";
import { commitSchema, currencyOf, handoffIdSchema, isJudged, type GivenHandoff, type Handoff } from "../agent/handoff.ts";
import { issueIdSchema, type DoneCriteria, type IssueId } from "../issue/issue.ts";
import type { CoordinatorId } from "../role.ts";
import type { Review } from "./review.ts";
import { checkoutProblems, type Checkout, type CheckoutRead } from "./checkout.ts";
import { outcome, type Outcome, type StoredVerdict, type Verdict } from "./verdict.ts";

export const checkIdSchema = z.uuid().brand<"checkId">();
export type CheckId = z.infer<typeof checkIdSchema>;

/**
 * A build parent's final check: its own done-criteria, on the default branch `defaultBranch`, once
 * the work of `merged`, its Done build sub-issues, was all merged there. No commit is named: its
 * verifier works in a fresh worktree that bb starts at origin's tip of the default branch, and the
 * commit judged is the one that worktree holds when the verifier returns, read then.
 */
const finalSubjectSchema = z.object({ kind: z.literal("final"), defaultBranch: z.string().min(1), merged: z.array(issueIdSchema) });

/**
 * What a check judges: an agent's done handoff, the commit it claims, the pull request it names, and
 * `branch`, the agent's branch as it handed off (agent.ts branchOf, on the checkout read then: the
 * one checked out; on a detached HEAD, the one its pull request is from, else the one an earlier
 * handoff had; else the one bb made its environment on; null: none), where that work's pull
 * request is read; or a build parent's final check. why kept on the check: the agent's own branch moves with its later handoffs, and an
 * accepted check's pull request must not.
 */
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
  /** The issue's criteria when it was made. why copied: the manager may edit the issue's meanwhile, and a verdict judges what its verifier was given. */
  criteria: DoneCriteria;
  /** The issue's verifier when it was made, copied as the criteria are (null: the plugin picks). */
  verifier: Execution | null;
  /** The issue's reviewer when a done handoff's check was made, copied as the verifier is (null: the plugin picks; a final check, which has no review, never has one). */
  reviewer: Execution | null;
  subject: CheckSubject;
  /** Its review (review.ts): a handoff's diff, read before its verifier starts. */
  review: Review;
  verdict: Verdict;
  /** The follow-up issue its findings that held without blocking were filed in when its issue passed, or, on the passing check, the one its pass filed (rounds/follow-up.ts); null: none. */
  followUpId: IssueId | null;
  /**
   * When the regional manager accepted its failed verdict as it is, into In review (issues.ts
   * statusEdit); null: never. why only the time: the manager is always the one who accepts, and its
   * reason is a decision recorded on the issue in the same write.
   */
  acceptedAt: number | null;
};

/** A check as its row stores it: its verdict not yet joined with the findings its verifier triaged (rounds/delta.ts readInOrder). */
export type StoredCheck = Omit<Check, "verdict"> & { verdict: StoredVerdict };

/** A build parent's final check. */
export type FinalCheck = Check & { subject: z.infer<typeof finalSubjectSchema> };

/** A check of an agent's done handoff. */
export type HandoffCheck = Check & { subject: Extract<CheckSubject, { kind: "handoff" }> };

/**
 * Of `agents`, those whose work the check judges, whose models its verifier keeps away from: the
 * one that handed off; for a final check, every one that held a Done build sub-issue whose merged
 * work it judges.
 */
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

/**
 * The outcomes of a check that a done handoff of the same code would only repeat: one still judging
 * it, and a pass. why not a failure, unless the manager accepted it: a verdict can fail on what lies
 * outside the commit (CI frozen into it as it settled, a service down), so a repeat after a failure
 * nobody accepted is checked again, and counts toward the cap as any failure does. why not
 * unverified, couldn't run or superseded: none of those judged the code.
 */
const STANDING_OUTCOMES: ReadonlySet<Outcome> = new Set(["pending", "waiting-for-ci", "pass"]);

/** A done handoff's commit, and the check a new done handoff of it would only repeat. */
export type Repeated = { headSha: string; check: Check };

/**
 * The commit and check a new done handoff (`given`) would only repeat, or null when it gets a check
 * of its own: the agent's latest handoff (`latest`, null: none) still stands (currencyOf), delivered
 * the same commit, and its check is judging it, passed it, or failed and was accepted, having judged
 * that commit on a clean tree; and the agent's environment read now (`now`) shows that commit on a
 * clean tree too. agent_handoff refuses such a handoff and stores nothing (verify.ts handoff). why
 * the check's tree as well as now's: a check of a dirty tree fails on it, so a repeat on the cleaned
 * tree is checked again. why here and not beside currencyOf (handoff.ts): it reads a verdict's
 * outcome, and verdict.ts loads handoff.ts through pr.ts, so handoff.ts can't load it back.
 */
export function repeatedCheck(latest: { handoff: Handoff; check: Check | null } | null, given: GivenHandoff, now: CheckoutRead): Repeated | null {
  if (latest === null || latest.check === null || given.status !== "done" || given.delivery.kind !== "commit") return null;
  const { handoff, check } = latest;
  const { headSha } = given.delivery;
  if (!isJudged(handoff) || handoff.delivery.headSha !== headSha || currencyOf(handoff, given.turnSeq) === "ended") return null;
  if (!STANDING_OUTCOMES.has(outcome(check.verdict)) && check.acceptedAt === null) return null;
  return cleanAt(headSha, judgedTree(check.verdict)) && cleanAt(headSha, now.kind === "read" ? now.checkout : null) ? { headSha, check } : null;
}

/** Whether a checkout (null: none read) is `headSha` on a clean tree. */
const cleanAt = (headSha: string, checkout: Checkout | null): boolean => checkout !== null && checkoutProblems(headSha, checkout).length === 0;

/** The tree a handoff's check judges: the read made as its agent handed off, which a queued, running and returned verdict keep; null for any other. */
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
