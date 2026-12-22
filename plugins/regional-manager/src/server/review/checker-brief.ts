import { decisionsText, type IssueDecision } from "../../model/decision.ts";
import { numberedRounds } from "../../model/feed/feed.ts";
import type { Issue, IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Check, HandoffCheck } from "../../model/verdict/check.ts";
import type { BlockingDefect } from "../../model/verdict/review.ts";
import { deltaOf, type Delta } from "../../model/verdict/rounds/delta.ts";
import type { Store } from "../store/store.ts";

export type Scope = Extract<Delta, { kind: "first" }> | (Extract<Delta, { kind: "after" }> & { round: number });

export function scopeOf(store: Pick<Store, "record" | "finalChecks">, check: HandoffCheck): Scope {
  const record = store.record(check.coordinatorId, check.issueId);
  const delta = deltaOf(earlierChecks(record, check));
  if (delta.kind === "first") return delta;
  const base = numberedRounds(record, store.finalChecks(check.coordinatorId, check.issueId)).find((round) => round.kind === "handoff" && round.handed.check?.id === delta.base.id);
  if (base === undefined) throw new Error(`The base of check ${check.id} is not one of ${check.issueId}'s rounds.`);
  return { ...delta, round: base.number };
}

export function earlierDefectsOf(store: Pick<Store, "record" | "finalChecks">, check: Check): BlockingDefect[] {
  const returned = earlierOfKind(store, check).flatMap(({ verdict }) => (verdict.state === "returned" ? [verdict] : []));
  return returned.at(-1)?.blocking ?? [];
}

function earlierOfKind(store: Pick<Store, "record" | "finalChecks">, check: Check): Check[] {
  const { subject } = check;
  switch (subject.kind) {
    case "handoff":
      return earlierChecks(store.record(check.coordinatorId, check.issueId), { ...check, subject });
    case "final": {
      const finals = store.finalChecks(check.coordinatorId, check.issueId);
      const at = finals.findIndex(({ id }) => id === check.id);
      if (at === -1) throw new Error(`The final check ${check.id} is not one of ${check.issueId}'s.`);
      return finals.slice(0, at);
    }
    default:
      return subject satisfies never;
  }
}

function earlierChecks(record: ReturnType<Store["record"]>, check: HandoffCheck): Check[] {
  const at = record.findIndex(({ handoff }) => handoff.id === check.subject.handoffId);
  if (at === -1) throw new Error(`The handoff of check ${check.id} is not on ${check.issueId}'s record.`);
  return record.slice(0, at).flatMap(({ check: earlier }) => (earlier === null ? [] : [earlier]));
}

type CheckedIssue = Issue & { brief: string; decisions: IssueDecision[] };

export function checkedIssue(store: Pick<Store, "issue" | "issueDecisions">, coordinatorId: CoordinatorId, issueId: IssueId): CheckedIssue {
  const issue = store.issue(coordinatorId, issueId);
  if (issue === null || issue.brief === null) throw new Error(`The issue ${issueId} of ${coordinatorId}, or its brief, is missing.`);
  return { ...issue, brief: issue.brief, decisions: store.issueDecisions(coordinatorId, issueId) };
}

export function decisionsPart(issueId: Issue["id"], decisions: readonly IssueDecision[]): string[] {
  const about = decisions.filter((decision) => decision.kind === "recorded" || decision.cap === null);
  if (about.length === 0) return [];
  return [`## Decisions on ${issueId}\n\nWhat the user and the regional manager decided about this issue: the decisions recorded on it, and the user's answers to the questions put to them. They are part of the work, as its brief is: work that follows one is never a finding, and a must-fix that breaks one breaks a recorded decision. A question not answered yet decides nothing.\n\n${decisionsText(about)}`];
}
