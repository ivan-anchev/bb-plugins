import { randomUUID } from "node:crypto";
import { z } from "zod";
import { agentIdSchema, type AgentId } from "../../../model/agent/agent.ts";
import { executionSchema } from "../../../model/agent/execution.ts";
import type { Copied } from "../../../model/attachment.ts";
import { diffStatSchema } from "../../../model/changes/diff-stat.ts";
import { handoffIdSchema, handoffReportSchema, type HandoffId, type Handoff, type NewHandoff, type Handed } from "../../../model/agent/handoff.ts";
import { doneCriteriaSchema, issueIdSchema, type Issue, type IssueId } from "../../../model/issue/issue.ts";
import { isVerified, kindSchema } from "../../../model/issue/kind.ts";
import type { Closure } from "../../../model/issue/status.ts";
import type { DecisionId } from "../../../model/decision.ts";
import type { InboxEvent } from "../../../model/inbox/inbox-event.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../../model/role.ts";
import { checkIdSchema, checkSubjectSchema, type Check, type CheckId, type FinalCheck, type StoredCheck } from "../../../model/verdict/check.ts";
import type { CheckoutRead } from "../../../model/verdict/checkout.ts";
import type { CiVerdict } from "../../../model/verdict/pr.ts";
import { firstReview, reviewSchema, type Review } from "../../../model/verdict/review.ts";
import { failureReasons, firstVerdict, isSettled, outcome, storedVerdictSchema, type FirstVerdict, type PrOfBranch, type StoredVerdict, type Verdict } from "../../../model/verdict/verdict.ts";
import { issueWritesCache } from "./issue-writes-cache.ts";
import { prStore } from "./pr-store.ts";
import type { ModelRef } from "../../../model/agent/execution.ts";
import { CAP_OPTIONS } from "../../../model/verdict/rounds/cap-choice.ts";
import { capAsks, capQuestionsOf, capQuestionText, countedFailures } from "../../../model/verdict/rounds/cap.ts";
import { readInOrder } from "../../../model/verdict/rounds/delta.ts";
import { filedWhen, followUpPlan, leftoversOf, ownFindingsOf, unmetOf, type FiledWhen, type Filing, type FollowUpOrigin } from "../../../model/verdict/rounds/follow-up.ts";
import { numberedRounds } from "../../../model/feed/feed.ts";
import { insertAttachments } from "../attachments-store.ts";
import { decisionsOf, insertDecision } from "../inbox/decision-rows.ts";
import { insertEvent } from "../inbox/inbox-store.ts";
import { json, jsonOrNull, nullableJson, type Db } from "../rows.ts";
import { countFixRound } from "./agents-store.ts";
import { fileIssue, issuesOf, type Acceptance } from "./issues-store.ts";

export type VerdictFrom = { state: "queued" } | { state: "running"; verifierThreadId: string };

export type ReviewReport = Pick<Extract<Review, { state: "reported" }>, "findings" | "earlier">;

export type ReviewFrom = { state: "queued" } | { state: "running"; reviewerThreadId: string };

type Returned = Extract<Verdict, { state: "returned" }>;

export type GivenUp = Omit<Extract<Verdict, { state: "could-not-run" }>, "state" | "at">;

export type ReceivedVerdict = Copied<Omit<Extract<StoredVerdict, { state: "returned" }>, "settlement" | "mustFixFails" | "at">>;

type NewCheck<C extends Check> = C & { verdict: FirstVerdict; followUpId: null; acceptedAt: null };

type Unreturned = Exclude<Verdict, { state: "returned" }>;

export type Settlement = Extract<Returned["settlement"], { kind: "checked" | "waiting-for-ci" }> | { kind: "sent-back" } | { kind: "maybe-sent-back" };

type OpenCheck = Check & { verdict: Extract<Verdict, { state: VerdictFrom["state"] }> };

export function startCheck(db: Db, checkId: CheckId, verifierThreadId: string): void {
  const queued = verdictOf(db, checkId);
  if (queued?.state === "queued") writeVerdict(db, checkId, { state: "running", verifierThreadId, nudged: false, declined: [], checkout: queued.checkout });
}

export function startReview(db: Db, checkId: CheckId, reviewerThreadId: string): void {
  moveReview(db, checkId, { state: "queued" }, { state: "running", reviewerThreadId, scoped: true });
}

function moveReview(db: Db, checkId: CheckId, from: ReviewFrom, next: Review): boolean {
  const row = db().prepare("SELECT review, verdict FROM checks WHERE id = ?").get(checkId);
  if (row === undefined) return false;
  const { review, verdict } = z.object({ review: json(reviewSchema), verdict: json(storedVerdictSchema) }).parse(row);
  const at = from.state === "queued" ? review.state === "queued" : review.state === "running" && review.reviewerThreadId === from.reviewerThreadId;
  if (verdict.state !== "queued" || !at) return false;
  db().prepare("UPDATE checks SET review = ? WHERE id = ?").run(JSON.stringify(next), checkId);
  return true;
}

function waitingForCi(db: Db, coordinatorId: CoordinatorId, agentId: AgentId): CheckId[] {
  return db()
    .prepare(
      `SELECT id FROM checks
        WHERE coordinator_id = ? AND json_extract(subject, '$.agentId') = ? AND json_extract(verdict, '$.settlement.kind') = 'waiting-for-ci'
        ORDER BY rowid`,
    )
    .all(coordinatorId, agentId)
    .map(toCheckId);
}

export function supersedeChecks(db: Db, coordinatorId: CoordinatorId, issueId: IssueId): void {
  supersedeOpen(db, coordinatorId, issueId);
  const waiting = db()
    .prepare("SELECT id FROM checks WHERE coordinator_id = ? AND issue_id = ? AND json_extract(verdict, '$.settlement.kind') = 'waiting-for-ci'")
    .all(coordinatorId, issueId)
    .map(toCheckId);
  for (const checkId of waiting) {
    const verdict = verdictOf(db, checkId);
    if (verdict?.state !== "returned") throw new Error(`The check ${checkId} waits for CI with no returned verdict.`);
    if (failureReasons(verdict, null).length > 0) continue;
    writeSettlement(db, checkId, { kind: "superseded" });
  }
}

function supersedeOpen(db: Db, coordinatorId: CoordinatorId, issueId: IssueId): boolean {
  const superseded: Verdict = { state: "superseded" };
  return (
    db()
      .prepare("UPDATE checks SET verdict = ? WHERE coordinator_id = ? AND issue_id = ? AND json_extract(verdict, '$.state') IN ('queued', 'running')")
      .run(JSON.stringify(superseded), coordinatorId, issueId).changes > 0
  );
}

export function checksStore(db: Db) {
  const histories = issueWritesCache<IssueHistory>(db);

  function verifies(coordinatorId: CoordinatorId): boolean {
    return z.object({ verify: z.number() }).parse(db().prepare("SELECT verify FROM coordinators WHERE id = ?").get(coordinatorId)).verify === 1;
  }

  function moveVerdict(checkId: CheckId, from: VerdictFrom, next: Unreturned): boolean {
    const current = verdictOf(db, checkId);
    if (current === null || !isAt(current, from)) return false;
    writeVerdict(db, checkId, next);
    return true;
  }

  function ownerOfHandoff(handoffId: HandoffId): { coordinatorId: CoordinatorId; issueId: IssueId } {
    const row = db().prepare("SELECT coordinator_id AS coordinatorId, issue_id AS issueId FROM handoffs WHERE id = ?").get(handoffId);
    return z.object({ coordinatorId: coordinatorIdSchema, issueId: issueIdSchema }).parse(row);
  }

  function ownerOf(checkId: CheckId): { coordinatorId: CoordinatorId; issueId: IssueId } {
    const row = db().prepare("SELECT coordinator_id AS coordinatorId, issue_id AS issueId FROM checks WHERE id = ?").get(checkId);
    return z.object({ coordinatorId: coordinatorIdSchema, issueId: issueIdSchema }).parse(row);
  }

  function handingAgentOf(checkId: CheckId): AgentId {
    const row = db().prepare("SELECT json_extract(subject, '$.agentId') AS agentId FROM checks WHERE id = ?").get(checkId);
    return z.object({ agentId: agentIdSchema }).parse(row).agentId;
  }

  function unsettled(checkId: CheckId): Returned | null {
    const verdict = verdictOf(db, checkId);
    return verdict?.state === "returned" && !isSettled(verdict) ? verdict : null;
  }

  function askAtCap(coordinatorId: CoordinatorId, issueId: IssueId, checkId: CheckId, at: number): DecisionId | null {
    const failures = countedFailures(handed("WHERE h.coordinator_id = ? AND h.issue_id = ? ORDER BY h.rowid", coordinatorId, issueId));
    const settled = failures.find(({ id }) => id === checkId)?.verdict;
    if (settled?.state !== "returned") return null;
    const cap = capAsks(failures.length, capQuestionsOf(decisionsOf(db, coordinatorId), issueId));
    return cap === null ? null : insertDecision(db, coordinatorId, { issueId, question: capQuestionText(issueId, settled, cap), context: null, details: null, options: CAP_OPTIONS, recommended: null, cap, askedBy: null }, at).id;
  }

  function fileOnPass(coordinatorId: CoordinatorId, issueId: IssueId, checkId: CheckId, merged: number | null, at: number): void {
    const passed = check(checkId);
    if (passed === null || outcome(passed.verdict) !== "pass") return;
    fileFollowUp(coordinatorId, issueId, checkId, "passed", closeOfPass(passed, merged), at);
  }

  function fileFollowUp(coordinatorId: CoordinatorId, issueId: IssueId, checkId: CheckId, when: FiledWhen, close: Closure | null, at: number): Issue | null {
    const record = handed("WHERE h.coordinator_id = ? AND h.issue_id = ? ORDER BY h.rowid", coordinatorId, issueId);
    const rounds = numberedRounds(record, finalChecksOf(coordinatorId, issueId));
    const collected = rounds.flatMap((begun) => {
      const judged = begun.kind === "handoff" ? begun.handed.check : begun.check;
      if (judged === null || judged.followUpId !== null) return [];
      const leftovers = leftoversOf(judged);
      const own = ownFindingsOf(judged);
      return leftovers.length === 0 && own.length === 0 ? [] : [{ round: begun.number, checkId: judged.id, leftovers, own }];
    });
    const plan = followUpPlan(issueId, firstOriginOf(coordinatorId, issueId), collected, filingOf(when, rounds, checkId, (branch) => prStore(db).prOfBranch(coordinatorId, branch)?.snapshot ?? null));
    if (plan === null) return null;
    const filed = fileIssue(db, coordinatorId, plan, new Map(close === null ? [] : [[issueId, close]]), at);
    if ("refused" in filed) throw new Error(`The follow-up of ${issueId} can't be filed: ${filed.refused}`);
    const stamp = db().prepare("UPDATE checks SET follow_up_id = ? WHERE id = ?");
    for (const stamped of new Set([...collected.map((round) => round.checkId), checkId])) stamp.run(filed.issue.id, stamped);
    return filed.issue;
  }

  function latestHandoffCheck(coordinatorId: CoordinatorId, issueId: IssueId): { id: CheckId; acceptedAt: number | null } | null {
    const row = db()
      .prepare("SELECT id, accepted_at AS acceptedAt FROM checks WHERE coordinator_id = ? AND issue_id = ? AND json_extract(subject, '$.kind') = 'handoff' ORDER BY rowid DESC LIMIT 1")
      .get(coordinatorId, issueId);
    return row === undefined ? null : z.object({ id: checkIdSchema, acceptedAt: z.number().nullable() }).parse(row);
  }

  const acceptance: Acceptance = {
    refusal(coordinatorId, issueId, checkId) {
      const latest = latestHandoffCheck(coordinatorId, issueId);
      if (latest?.id !== checkId) return `A newer handoff of ${issueId} replaced the verdict you accepted before the accept was written, so nothing changed. Read ${issueId} with issue_read, and decide once its new verdict comes.`;
      return latest.acceptedAt === null ? null : `${issueId}'s latest verdict was accepted already, so nothing changed.`;
    },
    accept(coordinatorId, issueId, checkId, at) {
      db().prepare("UPDATE checks SET accepted_at = ? WHERE id = ?").run(at, checkId);
      return fileFollowUp(coordinatorId, issueId, checkId, "accepted", null, at)?.id ?? null;
    },
  };

  function originOf(coordinatorId: CoordinatorId, issueId: IssueId): FollowUpOrigin | null {
    const row = db().prepare("SELECT issue_id AS origin FROM checks WHERE coordinator_id = ? AND follow_up_id = ? LIMIT 1").get(coordinatorId, issueId);
    if (row === undefined) return null;
    const { origin } = z.object({ origin: issueIdSchema }).parse(row);
    return { issueId: origin, when: filedWhen([...issueChecks(db, coordinatorId, origin).values()], issueId) };
  }

  function firstOriginOf(coordinatorId: CoordinatorId, issueId: IssueId): Issue {
    const origin = originOf(coordinatorId, issueId);
    if (origin !== null) return firstOriginOf(coordinatorId, origin.issueId);
    const [issue] = issuesOf(db, coordinatorId, issueId);
    if (issue === undefined) throw new Error(`The issue ${issueId} of ${coordinatorId} is missing.`);
    return issue;
  }

  function finalChecksOf(coordinatorId: CoordinatorId, issueId: IssueId): FinalCheck[] {
    const ids = db()
      .prepare("SELECT id FROM checks WHERE coordinator_id = ? AND issue_id = ? AND json_extract(subject, '$.kind') = 'final' ORDER BY rowid")
      .all(coordinatorId, issueId)
      .map(toCheckId);
    if (ids.length === 0) return [];
    const read = issueChecks(db, coordinatorId, issueId);
    return ids.map((id) => toFinalCheck(read.get(id) ?? null));
  }

  function insertCheck({ id, coordinatorId, issueId, subject, criteria, verifier, reviewer, review, verdict, at }: NewCheck<Check>, handoffId: HandoffId | null): void {
    db()
      .prepare("INSERT INTO checks (id, coordinator_id, issue_id, handoff_id, subject, criteria, verifier, reviewer, review, verdict, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, coordinatorId, issueId, handoffId, JSON.stringify(subject), JSON.stringify(criteria), jsonOrNull(verifier), jsonOrNull(reviewer), JSON.stringify(review), JSON.stringify(verdict), at);
  }

  const check = (checkId: CheckId): Check | null => readCheck(db, checkId);

  function handed(clause: string, ...params: string[]): Handed[] {
    const issues = new Map<string, Map<CheckId, Check>>();
    const checksOf = (coordinatorId: CoordinatorId, issueId: IssueId): Map<CheckId, Check> => {
      const key = JSON.stringify([coordinatorId, issueId]);
      const read = issues.get(key) ?? issueChecks(db, coordinatorId, issueId);
      issues.set(key, read);
      return read;
    };
    return db()
      .prepare(`SELECT ${HANDOFF_COLUMNS}, c.id AS checkId FROM handoffs h LEFT JOIN checks c ON c.handoff_id = h.id ${clause}`)
      .all(...params)
      .map((row) => {
        const { checkId } = z.object({ checkId: checkIdSchema.nullable() }).parse(row);
        const handoff = toHandoff(row);
        return { handoff, check: checkId === null ? null : (checksOf(handoff.coordinatorId, handoff.issueId).get(checkId) ?? null) };
      });
  }

  const historyOf = (coordinatorId: CoordinatorId, issueId: IssueId): IssueHistory =>
    histories.read(coordinatorId, issueId, () => ({ handed: handed("WHERE h.coordinator_id = ? AND h.issue_id = ? ORDER BY h.rowid", coordinatorId, issueId), finalChecks: finalChecksOf(coordinatorId, issueId) }));

  return {
    forgetHistories: histories.forget,

    verifies,

    setVerify(coordinatorId: CoordinatorId, verify: boolean, at: number): boolean {
      return db().transaction(() => {
        const changed = db().prepare("UPDATE coordinators SET verify = ? WHERE id = ? AND verify != ?").run(Number(verify), coordinatorId, Number(verify)).changes > 0;
        if (changed) insertEvent(db, coordinatorId, { kind: "verification-toggled", verify }, at);
        return changed;
      })();
    },

    insertHandoff(handoff: Copied<NewHandoff>, checkout: CheckoutRead, branch: string | null): Check | null {
      const { id, coordinatorId, issueId, agentId, at, turnSeq, changes, attachments: copied, ...report } = handoff;
      return db().transaction(() => {
        const stored = handoffReportSchema.parse({ ...report, attachments: insertAttachments(db, coordinatorId, copied) });
        db().prepare("UPDATE handoffs SET stands_through = NULL WHERE coordinator_id = ? AND agent_id = ? AND stands_through IS NOT NULL").run(coordinatorId, agentId);
        supersedeChecks(db, coordinatorId, issueId);
        db()
          .prepare("INSERT INTO handoffs (id, coordinator_id, issue_id, agent_id, report, turn_seq, stands_through, changes, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(id, coordinatorId, issueId, agentId, JSON.stringify(stored), turnSeq, turnSeq, changes === null ? null : JSON.stringify(changes), at);
        if (stored.status !== "done") {
          insertEvent(db, coordinatorId, { kind: "handoff", issueId, agentId, handoffId: id, status: stored.status }, at);
          return null;
        }
        const { kind, criteria, verifier, reviewer } = z
          .object({ kind: kindSchema, criteria: json(doneCriteriaSchema), verifier: nullableJson(executionSchema), reviewer: nullableJson(executionSchema) })
          .parse(db().prepare("SELECT kind, done_criteria AS criteria, verifier, reviewer FROM issues WHERE coordinator_id = ? AND id = ?").get(coordinatorId, issueId));
        if (!isVerified(kind)) {
          insertEvent(db, coordinatorId, { kind: "handoff", issueId, agentId, handoffId: id, status: stored.status }, at);
          return null;
        }
        if (stored.delivery.kind !== "commit") throw new Error(`A done handoff of ${issueId}, a ${kind} issue, delivers no commit to check.`);
        const { headSha, prUrl } = stored.delivery;
        const verdict = firstVerdict(verifies(coordinatorId), checkout, at);
        const made: NewCheck<Check> = {
          id: checkIdSchema.parse(randomUUID()),
          coordinatorId,
          issueId,
          at,
          criteria,
          verifier,
          reviewer,
          subject: { kind: "handoff", agentId, handoffId: id, headSha, prUrl, branch },
          review: firstReview(verdict),
          verdict,
          followUpId: null,
          acceptedAt: null,
        };
        insertCheck(made, id);
        if (made.verdict.state !== "queued") insertEvent(db, coordinatorId, { kind: "checked", issueId, checkId: made.id, asked: null }, at);
        return made;
      })();
    },

    insertFinalCheck(coordinatorId: CoordinatorId, issueId: IssueId, subject: Omit<FinalCheck["subject"], "kind">, at: number): FinalCheck {
      return db().transaction(() => {
        supersedeChecks(db, coordinatorId, issueId);
        const { criteria, verifier } = z
          .object({ criteria: json(doneCriteriaSchema), verifier: nullableJson(executionSchema) })
          .parse(db().prepare("SELECT done_criteria AS criteria, verifier FROM issues WHERE coordinator_id = ? AND id = ?").get(coordinatorId, issueId));
        const made: NewCheck<FinalCheck> = {
          id: checkIdSchema.parse(randomUUID()),
          coordinatorId,
          issueId,
          at,
          criteria,
          verifier,
          reviewer: null,
          subject: { kind: "final", ...subject },
          review: { state: "none" },
          verdict: firstVerdict(verifies(coordinatorId), null, at),
          followUpId: null,
          acceptedAt: null,
        };
        insertCheck(made, null);
        if (made.verdict.state !== "queued") insertEvent(db, coordinatorId, { kind: "checked", issueId, checkId: made.id, asked: null }, at);
        return made;
      })();
    },

    finalChecks: (coordinatorId: CoordinatorId, issueId: IssueId): readonly FinalCheck[] => historyOf(coordinatorId, issueId).finalChecks,

    originOf,

    acceptance,

    handoff: (id: HandoffId): Handed | null => handed("WHERE h.id = ?", id)[0] ?? null,

    latestHandoff: (coordinatorId: CoordinatorId, agentId: AgentId): Handed | null =>
      handed("WHERE h.coordinator_id = ? AND h.agent_id = ? ORDER BY h.rowid DESC LIMIT 1", coordinatorId, agentId)[0] ?? null,

    record: (coordinatorId: CoordinatorId, issueId: IssueId): readonly Handed[] => historyOf(coordinatorId, issueId).handed,

    check,

    openChecks(): OpenCheck[] {
      return db()
        .prepare("SELECT id FROM checks WHERE json_extract(verdict, '$.state') IN ('queued', 'running') ORDER BY rowid")
        .all()
        .map((row) => toOpenCheck(readCheck(db, toCheckId(row))));
    },

    standThrough(handoffId: HandoffId, turnSeq: number, told: Extract<InboxEvent, { kind: "answered" }> | null, at: number): boolean {
      return db().transaction(() => {
        const moved = db().prepare("UPDATE handoffs SET stands_through = ? WHERE id = ? AND stands_through IS NOT NULL AND stands_through < ?").run(turnSeq, handoffId, turnSeq).changes > 0;
        if (moved && told !== null) insertEvent(db, ownerOfHandoff(handoffId).coordinatorId, told, at);
        return moved;
      })();
    },

    voidHandoff(handoffId: HandoffId, told: Extract<InboxEvent, { kind: "idle-without-handoff" }> | null, unlessAccepted: CheckId | null, at: number): "voided" | "accepted" | "ended" {
      return db().transaction(() => {
        if (unlessAccepted !== null && check(unlessAccepted)?.acceptedAt !== null) return "accepted";
        if (db().prepare("UPDATE handoffs SET stands_through = NULL WHERE id = ? AND stands_through IS NOT NULL").run(handoffId).changes === 0) return "ended";
        const { coordinatorId, issueId } = ownerOfHandoff(handoffId);
        supersedeOpen(db, coordinatorId, issueId);
        if (told !== null) insertEvent(db, coordinatorId, told, at);
        return "voided";
      })();
    },

    markNudged(checkId: CheckId, verifierThreadId: string, nudged: boolean): boolean {
      return db().transaction(() => {
        const current = verdictOf(db, checkId);
        if (current?.state !== "running" || current.verifierThreadId !== verifierThreadId || current.nudged === nudged) return false;
        return moveVerdict(checkId, { state: "running", verifierThreadId }, { ...current, nudged });
      })();
    },

    recordDeclined(checkId: CheckId, verifierThreadId: string, asked: readonly string[]): boolean {
      return db().transaction(() => {
        const current = verdictOf(db, checkId);
        if (current?.state !== "running" || current.verifierThreadId !== verifierThreadId) return false;
        return moveVerdict(checkId, { state: "running", verifierThreadId }, { ...current, declined: [...current.declined, ...asked] });
      })();
    },

    receiveReview(checkId: CheckId, reviewerThreadId: string, { findings, earlier }: ReviewReport, model: ModelRef, at: number): boolean {
      return db().transaction(() => moveReview(db, checkId, { state: "running", reviewerThreadId }, { state: "reported", at, reviewerThreadId, findings, earlier, model }))();
    },

    rescopeReview(checkId: CheckId, reviewerThreadId: string): boolean {
      return db().transaction(() => moveReview(db, checkId, { state: "running", reviewerThreadId }, { state: "running", reviewerThreadId, scoped: true }))();
    },

    missReview(checkId: CheckId, from: ReviewFrom, reason: string, at: number): boolean {
      const reviewerThreadId = from.state === "running" ? from.reviewerThreadId : null;
      return db().transaction(() => moveReview(db, checkId, from, { state: "missed", at, reviewerThreadId, reason }))();
    },

    giveUpCheck(checkId: CheckId, from: VerdictFrom, why: GivenUp, at: number): CoordinatorId | null {
      return db().transaction(() => {
        if (!moveVerdict(checkId, from, { state: "could-not-run", at, ...why })) return null;
        const { coordinatorId, issueId } = ownerOf(checkId);
        insertEvent(db, coordinatorId, { kind: "checked", issueId, checkId, asked: null }, at);
        return coordinatorId;
      })();
    },

    receiveVerdict(checkId: CheckId, verdict: ReceivedVerdict, at: number): boolean {
      return db().transaction(() => {
        const running = verdictOf(db, checkId);
        if (running?.state !== "running" || running.verifierThreadId !== verdict.verifierThreadId) return false;
        const attachments = insertAttachments(db, ownerOf(checkId).coordinatorId, verdict.attachments);
        writeVerdict(db, checkId, { ...verdict, attachments, at, mustFixFails: true, settlement: { kind: "pending" } });
        return true;
      })();
    },

    claimFixRound(checkId: CheckId, ci: CiVerdict): void {
      db().transaction(() => {
        const verdict = unsettled(checkId);
        if (verdict === null || verdict.settlement.kind === "sending-back") throw new Error(`The verdict of check ${checkId} is not pending, so it has no round to claim.`);
        const { coordinatorId } = ownerOf(checkId);
        writeSettlement(db, checkId, { kind: "sending-back", round: countFixRound(db, coordinatorId, handingAgentOf(checkId), 1), ci });
      })();
    },

    settleReturned(checkId: CheckId, as: Settlement, at: number, merged: number | null): CoordinatorId | null {
      return db().transaction(() => {
        const verdict = unsettled(checkId);
        if (verdict === null) return null;
        const { settlement } = verdict;
        const { coordinatorId, issueId } = ownerOf(checkId);
        if (as.kind === "waiting-for-ci") {
          if (settlement.kind !== "pending") return null;
          writeSettlement(db, checkId, as);
          return coordinatorId;
        }
        if (as.kind === "checked") {
          if (settlement.kind === "sending-back") countFixRound(db, coordinatorId, handingAgentOf(checkId), -1);
          writeSettlement(db, checkId, as);
          insertEvent(db, coordinatorId, { kind: "checked", issueId, checkId, asked: askAtCap(coordinatorId, issueId, checkId, at) }, at);
          fileOnPass(coordinatorId, issueId, checkId, merged, at);
          return coordinatorId;
        }
        if (settlement.kind !== "sending-back") return null;
        const { round, ci } = settlement;
        writeSettlement(db, checkId, { kind: as.kind, round, ci });
        insertEvent(db, coordinatorId, as.kind === "sent-back" ? { kind: "sent-back", issueId, agentId: handingAgentOf(checkId), checkId, round } : { kind: "checked", issueId, checkId, asked: askAtCap(coordinatorId, issueId, checkId, at) }, at);
        return coordinatorId;
      })();
    },

    waitingForCi: (coordinatorId: CoordinatorId, agentId: AgentId): CheckId[] => waitingForCi(db, coordinatorId, agentId),

    unsettledChecks(): CheckId[] {
      return db().prepare("SELECT id FROM checks WHERE json_extract(verdict, '$.settlement.kind') IN ('pending', 'sending-back', 'waiting-for-ci') ORDER BY rowid").all().map(toCheckId);
    },
  };
}

function closeOfPass({ id, subject }: Check, merged: number | null): Closure | null {
  switch (subject.kind) {
    case "final":
      return { by: "final-check", checkId: id };
    case "handoff":
      return merged === null ? null : { by: "merge", number: merged };
    default:
      return subject satisfies never;
  }
}

type IssueHistory = { handed: readonly Handed[]; finalChecks: readonly FinalCheck[] };

const verdictOf = (db: Db, checkId: CheckId): Verdict | null => readCheck(db, checkId)?.verdict ?? null;

function readCheck(db: Db, checkId: CheckId): Check | null {
  const row = db().prepare("SELECT coordinator_id AS coordinatorId, issue_id AS issueId, rowid AS seq FROM checks WHERE id = ?").get(checkId);
  if (row === undefined) return null;
  const { coordinatorId, issueId, seq } = z.object({ coordinatorId: coordinatorIdSchema, issueId: issueIdSchema, seq: z.number() }).parse(row);
  return storedChecks(db, coordinatorId, issueId, seq).at(-1) ?? null;
}

const issueChecks = (db: Db, coordinatorId: CoordinatorId, issueId: IssueId): Map<CheckId, Check> =>
  new Map(storedChecks(db, coordinatorId, issueId, Number.MAX_SAFE_INTEGER).map((check) => [check.id, check]));

function storedChecks(db: Db, coordinatorId: CoordinatorId, issueId: IssueId, upTo: number): Check[] {
  const rows = db().prepare(`SELECT ${CHECK_COLUMNS} FROM checks WHERE coordinator_id = ? AND issue_id = ? AND rowid <= ? ORDER BY rowid`).all(coordinatorId, issueId, upTo);
  return readInOrder(rows.map((row): StoredCheck => checkRowSchema.parse(row)));
}

function writeVerdict(db: Db, checkId: CheckId, verdict: StoredVerdict): void {
  db().prepare("UPDATE checks SET verdict = ? WHERE id = ?").run(JSON.stringify(verdict), checkId);
}

function writeSettlement(db: Db, checkId: CheckId, settlement: Returned["settlement"]): void {
  db().prepare("UPDATE checks SET verdict = json_set(verdict, '$.settlement', json(?)) WHERE id = ?").run(JSON.stringify(settlement), checkId);
}

const isAt = (verdict: Verdict, from: VerdictFrom): boolean =>
  from.state === "queued" ? verdict.state === "queued" : verdict.state === "running" && verdict.verifierThreadId === from.verifierThreadId;

const toCheckId = (row: unknown): CheckId => z.object({ id: checkIdSchema }).parse(row).id;

const CHECK_COLUMNS = "id, coordinator_id AS coordinatorId, issue_id AS issueId, at, criteria, verifier, reviewer, subject, review, verdict, follow_up_id AS followUpId, accepted_at AS acceptedAt";
const checkRowSchema = z.object({
  id: checkIdSchema,
  coordinatorId: coordinatorIdSchema,
  issueId: issueIdSchema,
  at: z.number(),
  criteria: json(doneCriteriaSchema),
  verifier: nullableJson(executionSchema),
  reviewer: nullableJson(executionSchema),
  subject: json(checkSubjectSchema),
  review: json(reviewSchema),
  verdict: json(storedVerdictSchema),
  followUpId: issueIdSchema.nullable(),
  acceptedAt: z.number().nullable(),
});
function toFinalCheck(check: Check | null): FinalCheck {
  if (check === null) throw new Error("A listed final check is missing.");
  const { subject } = check;
  if (subject.kind !== "final") throw new Error(`The check ${check.id} is not a final check.`);
  return { ...check, subject };
}

function toOpenCheck(check: Check | null): OpenCheck {
  if (check === null) throw new Error("A listed open check is missing.");
  const { verdict } = check;
  if (verdict.state !== "queued" && verdict.state !== "running") throw new Error(`The check ${check.id} is ${verdict.state}, not waiting`);
  return { ...check, verdict };
}

const HANDOFF_COLUMNS = "h.id, h.coordinator_id AS coordinatorId, h.issue_id AS issueId, h.agent_id AS agentId, h.report, h.turn_seq AS turnSeq, h.stands_through AS standsThrough, h.changes, h.at";
const handoffRowSchema = z.object({
  id: handoffIdSchema,
  coordinatorId: coordinatorIdSchema,
  issueId: issueIdSchema,
  agentId: agentIdSchema,
  report: json(handoffReportSchema),
  turnSeq: z.number().int(),
  standsThrough: z.number().int().nullable(),
  changes: nullableJson(diffStatSchema),
  at: z.number(),
});

function toHandoff(row: unknown): Handoff {
  const { report, ...made } = handoffRowSchema.parse(row);
  return { ...made, ...report };
}

function filingOf(when: FiledWhen, rounds: ReturnType<typeof numberedRounds>, checkId: CheckId, prOf: PrOfBranch): Filing {
  if (when === "passed") return { when };
  for (const begun of rounds) {
    const check = begun.kind === "handoff" ? begun.handed.check : null;
    if (check?.id === checkId && check.verdict.state === "returned") return { when, unmet: unmetOf({ subject: check.subject, verdict: check.verdict }, begun.number, prOf) };
  }
  throw new Error(`The accepted check ${checkId} has no returned verdict on its issue's record.`);
}
