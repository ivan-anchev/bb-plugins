import type { Agent } from "../agent/agent.ts";
import type { Handed } from "../agent/handoff.ts";
import type { DecisionId, IssueDecision } from "../decision.ts";
import type { InboxEvent, StoredEvent } from "../inbox/inbox-event.ts";
import type { Issue } from "../issue/issue.ts";
import type { FiledWhen, FollowUpOrigin } from "../verdict/rounds/follow-up.ts";
import type { IssueStatus } from "../issue/status.ts";
import type { FinalCheck } from "../verdict/check.ts";
import { prBadgeSchema } from "../verdict/pr.ts";
import { timeOf, type Entry } from "./entry.ts";
import type { Comment } from "./comment.ts";
import type { Logged } from "./log-event.ts";
import { finalRoundOf, roundOf, type Round, type Step } from "./round.ts";

type FeedFacts = {
  issue: Pick<Issue, "createdAt">;
  agents: readonly Pick<Agent, "id" | "startedAt" | "ended">[];
  handed: readonly Handed[];
  finalChecks: readonly FinalCheck[];
  decisions: readonly IssueDecision[];
  events: readonly StoredEvent[];
  log: readonly Logged[];
  comments: readonly Comment[];
  followUps: readonly (Pick<Issue, "id" | "createdAt"> & { when: FiledWhen })[];
  followUpOf: FollowUpOrigin | null;
};

export function feedOf(facts: FeedFacts): Entry[] {
  const { lines, statuses, began } = readLog(facts.log);
  const others: Entry[] = [
    { kind: "created", at: facts.issue.createdAt, followUpOf: facts.followUpOf },
    ...facts.agents.flatMap(agentEntries),
    ...roundsOf(facts).map((round): Entry => ({ kind: "round", round })),
    ...facts.decisions.map((decision): Entry => ({ kind: "decision", decision })),
    ...facts.comments.map((comment): Entry => ({ kind: "comment", comment })),
    ...facts.followUps.map(({ id, createdAt, when }): Entry => ({ kind: "follow-up", at: createdAt, issueId: id, when })),
    ...facts.events.flatMap(({ at, event }) => eventEntries(at, event)),
  ];
  const placed = inOrder([...others.map((entry) => ({ at: timeOf(entry), seq: NOT_LOGGED, entry })), ...lines]);
  return inOrder(attachStatuses(placed, statuses, began)).map(({ entry }) => entry);
}

type Point = { at: number; seq: number };
const NOT_LOGGED = -1;
const isAfter = (a: Point, b: Point): boolean => a.at > b.at || (a.at === b.at && a.seq > b.seq);
const inOrder = <T extends Point>(items: readonly T[]): T[] => [...items].sort((a, b) => a.at - b.at || a.seq - b.seq);

type Placed = Point & { entry: Entry };
type Observed = Point & { shownAt: number; status: IssueStatus };

function readLog(log: readonly Logged[]): { lines: Placed[]; statuses: Observed[]; began: Point | null } {
  let latest = Number.NEGATIVE_INFINITY;
  const rows = log.map((row, seq) => {
    latest = Math.max(latest, row.at);
    return { ...row, seq, placedAt: latest };
  });
  const marker = rows.find(({ event }) => event.kind === "log-began") ?? null;
  const statuses = rows.flatMap(({ at, seq, placedAt, event }) => (event.kind === "status" && (marker === null || seq > marker.seq) ? [{ at: placedAt, seq, shownAt: at, status: event.status }] : []));
  const lines = rows.flatMap(({ at, seq, placedAt, event }): Placed[] => (event.kind === "status" ? [] : [{ at: placedAt, seq, entry: { kind: "logged", at, event } }]));
  return { lines, statuses, began: marker === null ? null : { at: marker.placedAt, seq: marker.seq } };
}

type Moment = Point & { entry: number; of: Entry; step: "handed" | "review" | "verdict" | "outcome" | null };

function attachStatuses(placed: readonly Placed[], statuses: readonly Observed[], began: Point | null): Placed[] {
  const below = placed.flatMap((one, index) => (began === null || isAfter(one, began) ? momentsOf(one, index) : []));
  const latestFirst = inOrder(below).reverse();
  const shown = new Map<string, IssueStatus>();
  const unexplained: Placed[] = [];
  let since = began;
  for (const observed of statuses) {
    const moment = latestFirst.find((candidate) => (since === null || isAfter(candidate, since)) && !isAfter(candidate, observed));
    const explained = moment !== undefined && (moment.step !== null || saysStatus(moment.of, observed.status));
    if (!explained) unexplained.push({ at: observed.at, seq: observed.seq, entry: { kind: "moved", at: observed.shownAt, status: observed.status } });
    else shown.set(momentKey(moment.entry, moment.step), observed.status);
    since = observed;
  }
  return [...placed.map((one, i) => ({ ...one, entry: withMoved(one.entry, (step) => shown.get(momentKey(i, step)) ?? null) })), ...unexplained];
}

const momentKey = (entry: number, step: Moment["step"]): string => `${entry}:${step}`;

function saysStatus(entry: Entry, status: IssueStatus): boolean {
  switch (entry.kind) {
    case "created":
      return status === "todo" || status === "backlog";
    case "agent-started":
      return status === "in-progress";
    case "pr":
      return status === "done" && entry.changes.includes("merged");
    case "logged":
      return loggedSays(entry.event, status);
    default:
      return false;
  }
}

function loggedSays(event: Extract<Entry, { kind: "logged" }>["event"], status: IssueStatus): boolean {
  switch (event.kind) {
    case "rested":
      return status === event.rest;
    case "closed":
      return status === (event.as === "canceled" ? "canceled" : "done");
    case "accepted":
      return status === "in-review";
    default:
      return false;
  }
}

function momentsOf({ entry, at, seq }: Placed, index: number): Moment[] {
  switch (entry.kind) {
    case "round": {
      const { handed, review, verdict, outcome } = entry.round;
      const steps: [Moment["step"], Step | null][] = [["handed", handed], ["review", reviewStep(review)], ["verdict", verdict?.step ?? null], ["outcome", outcome]];
      return steps.flatMap(([step, happened]) => (happened === null ? [] : [{ at: happened.at, seq: NOT_LOGGED, entry: index, of: entry, step }]));
    }
    case "moved":
    case "comment":
      return [];
    case "created":
    case "logged":
    case "agent-started":
    case "agent-ended":
    case "decision":
    case "pr":
    case "thread":
    case "follow-up":
    case "unblocked":
      return [{ at, seq, entry: index, of: entry, step: null }];
    default:
      return entry satisfies never;
  }
}

const reviewStep = (review: Round["review"]): Step | null => (review.state === "missed" || review.state === "reported" ? review.step : null);

function withMoved(entry: Entry, movedOf: (step: Moment["step"]) => IssueStatus | null): Entry {
  switch (entry.kind) {
    case "round": {
      const { round } = entry;
      const step = (name: Moment["step"], one: Step): Step => ({ ...one, moved: movedOf(name) });
      const review = round.review.state === "missed" || round.review.state === "reported" ? { ...round.review, step: step("review", round.review.step) } : round.review;
      const verdict = round.verdict === null ? null : { ...round.verdict, step: round.verdict.step === null ? null : step("verdict", round.verdict.step) };
      return { kind: "round", round: { ...round, handed: step("handed", round.handed), review, verdict, outcome: round.outcome === null ? null : step("outcome", round.outcome) } };
    }
    case "moved":
    case "comment":
    case "created":
    case "logged":
    case "agent-started":
    case "agent-ended":
    case "decision":
    case "pr":
    case "thread":
    case "follow-up":
    case "unblocked":
      return entry;
    default:
      return entry satisfies never;
  }
}

function roundsOf({ handed, finalChecks, events }: FeedFacts): Round[] {
  const outcomeAt = outcomeTimes(events);
  const asked = askedByCheck(events);
  return numberedRounds(handed, finalChecks).map((begun) => {
    if (begun.kind === "final") return finalRoundOf(begun.check, begun.number, outcomeAt.get(begun.check.id) ?? null);
    const { check } = begun.handed;
    return roundOf(begun.handed, begun.number, check === null ? null : (outcomeAt.get(check.id) ?? null), check === null ? null : (asked.get(check.id) ?? null));
  });
}

export function numberedRounds(handed: readonly Handed[], finalChecks: readonly FinalCheck[]): ({ kind: "handoff"; handed: Handed; number: number } | { kind: "final"; check: FinalCheck; number: number })[] {
  const begun = sortByTime([
    ...handed.map((one) => ({ at: one.handoff.at, round: { kind: "handoff", handed: one } as const })),
    ...finalChecks.map((check) => ({ at: check.at, round: { kind: "final", check } as const })),
  ]);
  return begun.map(({ round }, i) => ({ ...round, number: i + 1 }));
}

function askedByCheck(events: readonly StoredEvent[]): Map<string, DecisionId> {
  return new Map(events.flatMap(({ event }) => (event.kind === "checked" && event.asked !== null ? [[event.checkId, event.asked] as const] : [])));
}

function outcomeTimes(events: readonly StoredEvent[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const { at, event } of events) {
    if ((event.kind === "checked" || event.kind === "sent-back") && !times.has(event.checkId)) times.set(event.checkId, at);
  }
  return times;
}

function agentEntries({ id, startedAt, ended }: FeedFacts["agents"][number]): Entry[] {
  const started: Entry = { kind: "agent-started", at: startedAt, agentId: id };
  return ended === null ? [started] : [started, { kind: "agent-ended", at: ended.at, agentId: id, how: ended.how }];
}

function eventEntries(at: number, event: InboxEvent): Entry[] {
  switch (event.kind) {
    case "pr":
      return [{ kind: "pr", at, pr: prBadgeSchema.parse(event.pr), changes: event.changes }];
    case "idle-without-handoff":
      return [{ kind: "thread", at, agentId: event.agentId, event: { kind: "reported-back", lastAnswer: event.lastAnswer } }];
    case "answered":
      return [{ kind: "thread", at, agentId: event.agentId, event: { kind: "answered", lastAnswer: event.lastAnswer } }];
    case "failed":
      return [{ kind: "thread", at, agentId: event.agentId, event: { kind: "failed", error: event.error } }];
    case "needs-input":
      return [{ kind: "thread", at, agentId: event.agentId, event: { kind: "needs-input", question: event.question } }];
    case "unblocked":
      return [{ kind: "unblocked", at, by: event.by }];
    case "comment-to-you":
    case "comment":
    case "handoff":
    case "checked":
    case "sent-back":
    case "returned-to-todo":
    case "verification-toggled":
    case "chat-switched":
    case "compact-at-changed":
    case "memory-edited":
    case "reminder":
    case "decision-answered":
    case "coordinator-edited-files":
    case "coordinator-tree-clean":
      return [];
    default:
      return event satisfies never;
  }
}

const sortByTime = <T extends { at: number }>(items: readonly T[]): T[] => [...items].sort((a, b) => a.at - b.at);
