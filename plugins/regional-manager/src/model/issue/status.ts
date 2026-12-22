import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Agent, EndedHow } from "../agent/agent.ts";
import type { Handed, HandoffId } from "../agent/handoff.ts";
import type { Check, CheckId, FinalCheck } from "../verdict/check.ts";
import { prRef, type CiVerdict, type PrSnapshot } from "../verdict/pr.ts";
import { reviewPending } from "../verdict/review.ts";
import type { Decision } from "../decision.ts";
import { capLock, capQuestionsOf, capText, questionWaitedOn, type CapQuestion } from "../verdict/rounds/cap.ts";
import { ciVerdictOf, failureHeadline, mayHaveReachedAgent, outcome, wasSentBack, type Verdict } from "../verdict/verdict.ts";
import type { Issue, IssueId } from "./issue.ts";
import { isVerified, PIPELINES, shipsCode, type Kind, type Stage } from "./kind.ts";
import { blockedBy, isClosed, statusIn, type Related } from "./relations.ts";

export const issueStatusSchema = z.enum(["backlog", "todo", "in-progress", "reviewing", "verifying", "in-review", "done", "canceled"]);
export type IssueStatus = z.infer<typeof issueStatusSchema>;

export const STATUS_LABELS: Record<IssueStatus, string> = {
  backlog: "Backlog",
  todo: "Todo",
  "in-progress": "In progress",
  reviewing: "Reviewing",
  verifying: "Verifying",
  "in-review": "In review",
  done: "Done",
  canceled: "Canceled",
};

type ThreadRow = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

export type HolderThread = Pick<ThreadRow, "status" | "hasPendingInteraction">;

export type Standing = { handed: Handed; overtaken: boolean };

export type IssueFacts = {
  issue: Issue;
  holder: { agent: Agent; thread: HolderThread | null; current: Standing | null } | null;
  ended: { how: EndedHow; left: Handed | null } | null;
  accepted: Handed | null;
  pr: PrSnapshot | null;
  openDecisions: readonly Decision[];
  finalCheck: FinalCheck | null;
  verifierAsks: boolean;
};

export type IssueView = {
  issue: Issue;
  status: IssueStatus;
  needsYou: string | null;
  headline: string | null;
  holder: Agent | null;
  placing: Check | null;
  pr: PrSnapshot | null;
  blockedBy: Related[];
  blocks: Related[];
  subIssues: { done: number; total: number } | null;
  closedBy: Closure | null;
  capLock: CapQuestion | null;
  finalCheckDue: IssueId[] | null;
};

export type Closure =
  | { by: "manager"; as: NonNullable<Issue["closed"]>["as"] }
  | { by: "merge"; number: number }
  | { by: "handoff"; handoffId: HandoffId }
  | { by: "sub-issues"; closes: Closure[] }
  | { by: "final-check"; checkId: CheckId };

type Placed = Omit<IssueView, "blockedBy" | "blocks" | "capLock">;

type Placing = Pick<IssueView, "status" | "headline" | "needsYou">;

export function issueViews(all: readonly IssueFacts[]): IssueView[] {
  const leaves = all.map(issueView);
  const subIssuesOf = (id: IssueId): Placed[] => leaves.filter(({ issue }) => issue.parentId === id);
  const placed = all.map((facts, i) => {
    const subIssues = subIssuesOf(facts.issue.id);
    return subIssues.length === 0 ? at(leaves, i) : parentView(facts, subIssues);
  });
  const statuses = new Map(placed.map(({ issue, status }) => [issue.id, status]));
  const issues = new Map(all.map(({ issue }) => [issue.id, issue]));
  return placed.map((view, i) => {
    const capLock = lockAt(at(all, i).openDecisions, view);
    if (isClosed(view.status)) return { ...view, blockedBy: [], blocks: [], capLock };
    const parent = view.issue.parentId === null ? null : (issues.get(view.issue.parentId) ?? null);
    return { ...view, needsYou: ledByCap(capLock, view.needsYou), blockedBy: blockedBy(view.issue, parent, (id) => statusIn(statuses, id)), blocks: openDependents(placed, view.issue.id), capLock };
  });
}

const ledByCap = (lock: CapQuestion | null, needsYou: string | null): string | null => (lock === null ? needsYou : `${capText(lock.cap)}: ${needsYou ?? lock.question}`);

const openDependents = (placed: readonly Placed[], id: IssueId): Related[] =>
  placed.filter(({ issue, status }) => issue.dependsOn.includes(id) && !isClosed(status)).map(({ issue, status }) => ({ id: issue.id, status }));

const CLOSED = { canceled: { status: "canceled", headline: "Canceled" }, accepted: { status: "done", headline: "Accepted" } } as const;

function issueView({ issue, holder, ended, accepted, pr, openDecisions, verifierAsks }: IssueFacts): Placed {
  const base = { issue, holder: holder?.agent ?? null, pr, placing: null, subIssues: null, finalCheckDue: null };
  const final = finalOf(issue, pr);
  if (final !== null) return { ...base, ...final, needsYou: waitingOn({ status: final.status, needsYou: null }, openDecisions) };
  if (accepted !== null) {
    const placed = byHandoff(issue.kind, accepted, { pr, verifierAsks, fixRounds: 0 });
    return { ...base, ...placed, placing: accepted.check, needsYou: waitingOn(placed, openDecisions), closedBy: handedOffClose(placed, accepted) };
  }
  if (holder !== null) {
    const placed = held(issue.kind, holder, { pr, verifierAsks });
    return { ...base, ...placed, needsYou: waitingOn(placed, openDecisions), closedBy: handedOffClose(placed, holder.current?.handed ?? null) };
  }
  const left = ended?.left ?? null;
  const after = left === null ? null : placedByLeft(issue.kind, left, { pr, verifierAsks });
  if (left !== null && after !== null) return { ...base, ...after, placing: left.check, needsYou: waitingOn(after, openDecisions), closedBy: handedOffClose(after, left) };
  return { ...base, status: issue.rest, headline: restingHeadline(issue.rest, ended?.how ?? null), needsYou: waitingOn({ status: issue.rest, needsYou: null }, openDecisions), closedBy: null };
}

const waitingOn = ({ status, needsYou }: Pick<Placing, "status" | "needsYou">, open: readonly Decision[]): string | null => {
  const asked = askedNow(status, open);
  return asked === null || (asked.cap !== null && needsYou !== null) ? needsYou : asked.question;
};

const askedNow = (status: IssueStatus, open: readonly Decision[]): Decision | null =>
  questionWaitedOn(
    [...open].sort((a, b) => a.askedAt - b.askedAt),
    isClosed(status),
  );

const lockAt = (open: readonly Decision[], { issue, status }: Pick<Placed, "issue" | "status">): CapQuestion | null => capLock(capQuestionsOf(open, issue.id), isClosed(status));

const handedOffClose = ({ status }: Pick<Placing, "status">, handed: Handed | null): Closure | null =>
  status === "done" && handed !== null ? { by: "handoff", handoffId: handed.handoff.id } : null;

function parentView({ issue, openDecisions, finalCheck, verifierAsks }: IssueFacts, subIssues: readonly Placed[]): Placed {
  const done = subIssues.filter(({ status }) => status === "done");
  const counted = subIssues.filter(({ status }) => status !== "canceled");
  const base = { issue, holder: null, pr: null, placing: null, subIssues: { done: done.length, total: counted.length }, finalCheckDue: null };
  const final = finalOf(issue, null);
  if (final !== null) return { ...base, ...final, needsYou: waitingOn({ status: final.status, needsYou: null }, openDecisions) };
  if (done.length > 0 && subIssues.every(({ status }) => isClosed(status))) {
    if (!isVerified(issue.kind)) return { ...base, status: "done", headline: null, needsYou: null, closedBy: closedBySubIssues(subIssues) };
    const builds = done.filter(({ issue: sub }) => shipsCode(sub.kind));
    const unmerged = builds.filter(({ pr }) => pr?.state !== "merged").map(({ issue: sub }) => sub.id);
    if (unmerged.length > 0) return { ...base, ...flagged(`${unmerged.join(", ")} ${unmerged.length === 1 ? "isn't" : "aren't"} merged, so ${issue.id}'s work isn't all on the default branch`), closedBy: null };
    const placed = finalCheckPlaces(issue, finalCheck, builds.map(({ issue: sub }) => sub.id), verifierAsks);
    return { ...base, ...placed, needsYou: waitingOn(placed, openDecisions) };
  }
  const started = subIssues.some(({ status }) => status !== "backlog" && status !== "todo" && status !== "canceled");
  const status = started ? "in-progress" : subIssues.some(({ status }) => status === "todo") ? "todo" : issue.rest;
  return { ...base, status, headline: askedNow(status, openDecisions)?.question ?? null, needsYou: waitingOn({ status, needsYou: null }, openDecisions), closedBy: null };
}

function finalCheckPlaces(issue: Issue, latest: FinalCheck | null, merged: IssueId[], verifierAsks: boolean): Placing & Pick<Placed, "placing" | "closedBy" | "finalCheckDue"> {
  const open = { closedBy: null, finalCheckDue: null };
  const due = (): Placing & Pick<Placed, "placing" | "closedBy" | "finalCheckDue"> =>
    issue.doneCriteria.length === 0
      ? { ...flagged(`${issue.id} has no done-criteria for its final check`), placing: null, ...open }
      : { status: "verifying", headline: "Final check due", needsYou: null, placing: null, closedBy: null, finalCheckDue: merged };
  if (latest === null || merged.some((id) => !latest.subject.merged.includes(id))) return due();
  const placing = { placing: latest };
  const result = outcome(latest.verdict);
  switch (result) {
    case "pending":
    case "waiting-for-ci":
      return { status: "verifying", headline: `Final check running${asking(latest.verdict, verifierAsks)}`, needsYou: null, ...placing, ...open };
    case "superseded":
      return due();
    case "pass":
      return { status: "done", headline: "✓ Final check passed", needsYou: null, ...placing, closedBy: { by: "final-check", checkId: latest.id }, finalCheckDue: null };
    case "unverified":
      return { status: "in-review", headline: "Unverified: verification was off", needsYou: null, ...placing, ...open };
    case "fail":
      return { ...flagged("✗ Final check failed"), ...placing, ...open };
    case "could-not-run":
      return { ...flagged(`Couldn't run its final check${because(latest.verdict)}`), ...placing, ...open };
    default:
      return result satisfies never;
  }
}

export function headlineText({ headline, subIssues }: Pick<IssueView, "headline" | "subIssues">): string {
  const count = subIssues === null ? null : `${subIssues.done}/${subIssues.total} done`;
  return [count, headline].filter((part) => part !== null).join(". ");
}

const closedBySubIssues = (subIssues: readonly Placed[]): Closure => ({ by: "sub-issues", closes: subIssues.flatMap(({ closedBy }) => (closedBy === null ? [] : [closedBy])) });

function restingHeadline(rest: Issue["rest"], endedHow: EndedHow | null): string {
  if (rest === "backlog") return "Not planned";
  switch (endedHow) {
    case null:
      return "Not started";
    case "spawn-failed":
      return "bb never started its agent's thread";
    case "stopped":
    case "archived":
    case "deleted":
    case "replaced":
      return `Its agent was ${endedHow}`;
    default:
      return endedHow satisfies never;
  }
}

function finalOf(issue: Issue, pr: PrSnapshot | null): Pick<IssueView, "status" | "headline" | "closedBy"> | null {
  if (issue.closed !== null) return { ...CLOSED[issue.closed.as], closedBy: { by: "manager", as: issue.closed.as } };
  return pr?.state === "merged" ? { status: "done", headline: `Merged ${prRef(pr)}`, closedBy: { by: "merge", number: pr.number } } : null;
}

export const keepsPlaceAfterEnd = (issue: Issue, left: Handed | null, accepted: Handed | null, pr: PrSnapshot | null): boolean =>
  finalOf(issue, pr) !== null || accepted !== null || (left !== null && placedByLeft(issue.kind, left, { pr, verifierAsks: false }) !== null);

export function acceptedOf(record: readonly Handed[]): (Handed & { check: Check }) | null {
  const latest = latestChecked(record);
  return latest !== null && latest.check.acceptedAt !== null ? latest : null;
}

export const latestChecked = (record: readonly Handed[]): (Handed & { check: Check }) | null =>
  record.flatMap(({ handoff, check }) => (check === null ? [] : [{ handoff, check }])).at(-1) ?? null;

function placedByLeft(kind: Kind, left: Handed, around: Omit<Around, "fixRounds">): Placing | null {
  const after = byHandoff(kind, left, { ...around, fixRounds: 0 });
  return after.status === "in-progress" ? null : after;
}

function held(kind: Kind, { agent, thread, current }: NonNullable<IssueFacts["holder"]>, around: Omit<Around, "fixRounds">): Placing & Pick<IssueView, "placing"> {
  const working = (headline: string) => ({ status: "in-progress", headline, needsYou: null, placing: null }) as const;
  if (agent.threadId === null) return { ...flagged(UNCONFIRMED), placing: null };
  if (thread === null) return working("Its thread is gone");
  if (thread.hasPendingInteraction) return { ...flagged("Waiting for an answer or an approval in its thread"), placing: null };
  if (thread.status === "error") return { ...flagged("Its last turn failed"), placing: null };
  if (current !== null && (!current.overtaken || isFixRound(current.handed))) {
    return { ...byHandoff(kind, current.handed, { ...around, fixRounds: agent.fixRounds }), placing: current.handed.check };
  }
  switch (thread.status) {
    case "idle":
      return working(IDLE);
    case "pending":
      return working("Waiting to start");
    case "starting":
      return working("Starting");
    case "active":
      return working("Working");
    case "stopping":
      return working("Stopping");
    default:
      thread.status satisfies never;
      return working(IDLE);
  }
}

const isFixRound = ({ check }: Handed): boolean => check !== null && wasSentBack(check.verdict);

const IDLE = "Its turn ended without a handoff";
const UNCONFIRMED = "No thread: bb never confirmed starting one. agent_stop ends the agent at once; then agent_start again";

function byHandoff(kind: Kind, { handoff, check }: Handed, around: Around): Placing {
  switch (handoff.status) {
    case "blocked":
      return flagged(`Blocked: ${handoff.summary}`);
    case "gave-up":
      return flagged(`Gave up: ${handoff.summary}`);
    case "done":
      return walk(kind, { summary: handoff.summary, check, ...around });
    default:
      return handoff satisfies never;
  }
}

type Around = { fixRounds: number; pr: PrSnapshot | null; verifierAsks: boolean };

type Evidence = { summary: string; check: Check | null } & Around;

function walk(kind: Kind, evidence: Evidence): Placing {
  for (const stage of PIPELINES[kind].stages) {
    const at = STAGES[stage](evidence);
    if (at !== "left") return at;
  }
  return { status: "done", headline: `Handed off: ${evidence.summary}`, needsYou: null };
}

const STAGES: Record<Stage, (evidence: Evidence) => Placing | "left"> = {
  reviewing({ summary, check }) {
    const { verdict, review } = checked(check);
    return reviewPending({ review, verdict }) ? { status: "reviewing", headline: `Reviewing: ${summary}`, needsYou: null } : "left";
  },
  verifying({ summary, check, fixRounds, pr, verifierAsks }) {
    const { verdict, acceptedAt } = checked(check);
    const result = outcome(verdict);
    switch (result) {
      case "pending":
        return { status: "verifying", headline: `Verifying${asking(verdict, verifierAsks)}: ${summary}`, needsYou: null };
      case "waiting-for-ci":
        return { status: "verifying", headline: `Waiting for CI${pr === null ? "" : ` on ${prRef(pr)}`}: ${summary}`, needsYou: null };
      case "pass":
      case "unverified":
        return "left";
      case "fail":
        if (acceptedAt !== null) return "left";
        if (wasSentBack(verdict)) return { status: "in-progress", headline: `Fixing its verifier's findings: ${summary}`, needsYou: null };
        return flagged(`${failureHeadline(verdict)}${failureNote(verdict, fixRounds)}: ${summary}`);
      case "could-not-run":
        return flagged(`Couldn't verify${because(verdict)}: ${summary}`);
      case "superseded":
        return { status: "in-progress", headline: `Replaced by a newer handoff: ${summary}`, needsYou: null };
      default:
        return result satisfies never;
    }
  },
  "in-review"({ summary, check }) {
    return { status: "in-review", headline: `${inReviewWords(checked(check))}: ${summary}`, needsYou: null };
  },
};

function inReviewWords({ verdict, acceptedAt, followUpId }: Check): string {
  const result = outcome(verdict);
  if (result === "pass") return `✓ Verified${passNote(ciOfReturned(verdict))}`;
  if (result !== "fail" || acceptedAt === null) return "Unverified";
  return followUpId === null ? "Accepted as is" : "Accepted with follow-ups";
}

function at<Item>(items: readonly Item[], i: number): Item {
  const item = items[i];
  if (item === undefined) throw new Error(`No view for issue ${i}`);
  return item;
}

function checked(check: Check | null): Check {
  if (check === null) throw new Error("A done handoff of a verified kind has no check");
  return check;
}

const flagged = (reason: string): Placing => ({ status: "in-progress", headline: reason, needsYou: reason });

const asking = (verdict: Verdict, verifierAsks: boolean): string =>
  verdict.state === "running" && verifierAsks ? ", its verifier asking for an answer or an approval, which the plugin declines" : "";

const because = (verdict: Verdict): string => (verdict.state === "could-not-run" ? `, as ${verdict.reason}` : "");

function failureNote(verdict: Verdict, fixRounds: number): string {
  if (mayHaveReachedAgent(verdict)) return ", its findings may or may not have reached it";
  return fixRounds > 0 ? " after its fix round" : "";
}

function passNote(ci: CiVerdict | null): string {
  if (ci?.kind === "not-checked") return ", CI not checked";
  return ci?.kind === "no-checks" ? ", no CI checks" : "";
}

const ciOfReturned = (verdict: Verdict): CiVerdict | null => (verdict.state === "returned" ? ciVerdictOf(verdict) : null);
