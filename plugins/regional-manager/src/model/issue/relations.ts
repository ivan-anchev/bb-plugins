import type { Issue, IssueId } from "./issue.ts";
import type { Closure, IssueStatus, IssueView } from "./status.ts";

type Shape = Pick<Issue, "id" | "dependsOn" | "parentId">;

type Viewed = Pick<IssueView, "status" | "blockedBy" | "subIssues" | "capLock"> & { issue: Shape };

export type Related = { id: IssueId; status: IssueStatus };

export type Relations = { parent: Related | null; subIssues: Related[]; dependsOn: Related[]; blocks: Related[] };

type ClosedStatus = Extract<IssueStatus, "done" | "canceled">;

export const isClosed = (status: IssueStatus): status is ClosedStatus => status === "done" || status === "canceled";

export function blockedBy(issue: Pick<Shape, "dependsOn">, parent: Pick<Shape, "dependsOn"> | null, statusOf: (id: IssueId) => IssueStatus): Related[] {
  const dependencies = new Set([...issue.dependsOn, ...(parent?.dependsOn ?? [])]);
  return [...dependencies].map((id) => ({ id, status: statusOf(id) })).filter(({ status }) => !isClosed(status));
}

export const isReady = ({ status, blockedBy, subIssues, capLock }: Pick<IssueView, "status" | "blockedBy" | "subIssues" | "capLock">): boolean =>
  status === "todo" && blockedBy.length === 0 && subIssues === null && capLock === null;

export function newlyReady(before: readonly Viewed[], after: readonly Viewed[]): IssueId[] {
  const readyBefore = new Set(before.filter(isReady).map(({ issue }) => issue.id));
  return after.filter((view) => isReady(view) && !readyBefore.has(view.issue.id)).map(({ issue }) => issue.id);
}

type Unblocking = { issueId: IssueId; by: IssueId; closedAs: ClosedStatus };

export type CloseKey = string;

export type Closes = ReadonlyMap<IssueId, Closure>;

export const closesOf = (views: readonly (Pick<IssueView, "closedBy"> & { issue: Shape })[]): Closes =>
  new Map(views.flatMap(({ issue, closedBy }) => (closedBy === null ? [] : [[issue.id, closedBy] as const])));

export type KnownCloses = ReadonlyMap<IssueId, ReadonlyMap<IssueId, CloseKey | null>>;

type Announced = Pick<IssueView, "status" | "blockedBy" | "closedBy"> & { issue: Shape };

export function unblockedSince(known: KnownCloses, views: readonly Announced[]): { unblocked: Unblocking[]; learned: Map<IssueId, Map<IssueId, CloseKey>> } {
  const byId = new Map(views.map((view) => [view.issue.id, view]));
  const reads = views.flatMap((view) => {
    const before = known.get(view.issue.id);
    return before === undefined ? [] : [{ view, ...dependenciesRead(view.issue, before, byId) }];
  });
  const announced = new Map<IssueId, Unblocking>();
  for (const { view, news: [by] } of reads) {
    if (by === undefined) continue;
    const subIssues = views.filter(({ issue }) => issue.parentId === view.issue.id);
    for (const { issue, status, blockedBy } of subIssues.length === 0 ? [view] : subIssues) {
      if (!isClosed(status) && blockedBy.length === 0 && !announced.has(issue.id)) announced.set(issue.id, { issueId: issue.id, ...by });
    }
  }
  return {
    unblocked: [...announced.values()],
    learned: new Map(reads.filter(({ closes }) => closes.size > 0).map(({ view, closes }) => [view.issue.id, closes])),
  };
}

function dependenciesRead(issue: Shape, before: ReadonlyMap<IssueId, CloseKey | null>, byId: ReadonlyMap<IssueId, Announced>) {
  const closes = new Map<IssueId, CloseKey>();
  const news: Omit<Unblocking, "issueId">[] = [];
  for (const dependency of issue.dependsOn) {
    const was = before.get(dependency);
    const { status, closedBy } = named(byId, dependency);
    if (was === undefined || closedBy === null || !isClosed(status)) continue;
    const known = workIn(was);
    const fresh = workOf(closedBy).filter((work) => !known.has(work));
    if (fresh.length === 0) continue;
    closes.set(dependency, keyOf([...known, ...fresh]));
    news.push({ by: dependency, closedAs: status });
  }
  return { closes, news };
}

export function knownClose(closes: Closes, id: IssueId): CloseKey | null {
  const close = closes.get(id);
  const work = close === undefined ? [] : workOf(close);
  return work.length === 0 ? null : keyOf(work);
}

function workOf(closure: Closure): string[] {
  switch (closure.by) {
    case "manager":
      return [];
    case "merge":
      return [`merged #${closure.number}`];
    case "handoff":
      return [`handed off ${closure.handoffId}`];
    case "sub-issues":
      return closure.closes.flatMap(workOf);
    case "final-check":
      return [`final check ${closure.checkId}`];
    default:
      return closure satisfies never;
  }
}

const keyOf = (work: readonly string[]): CloseKey => [...work].sort().join(WORK_SEPARATOR);

const workIn = (key: CloseKey | null): ReadonlySet<string> => new Set(key === null ? [] : key.split(WORK_SEPARATOR));

const WORK_SEPARATOR = ", ";

export function relationsOf(views: readonly Viewed[], { id, dependsOn, parentId }: Shape): Relations {
  const statuses = new Map(views.map(({ issue, status }) => [issue.id, status]));
  const related = (other: IssueId): Related => ({ id: other, status: statusIn(statuses, other) });
  return {
    parent: parentId === null ? null : related(parentId),
    subIssues: views.filter(({ issue }) => issue.parentId === id).map(({ issue }) => related(issue.id)),
    dependsOn: dependsOn.map(related),
    blocks: dependentsOf(views.map(({ issue }) => issue), id).map(related),
  };
}

export const dependentsOf = (issues: readonly Shape[], id: IssueId): IssueId[] => issues.filter(({ dependsOn }) => dependsOn.includes(id)).map((issue) => issue.id);

export const statusIn = (statuses: ReadonlyMap<IssueId, IssueStatus>, id: IssueId): IssueStatus => named(statuses, id);

function named<T>(byId: ReadonlyMap<IssueId, T>, id: IssueId): T {
  const value = byId.get(id);
  if (value === undefined) throw new Error(`The issue ${id} a relation names is missing.`);
  return value;
}

export function relationProblem(issues: readonly Shape[], changed: Shape): string | null {
  const byId = new Map([...issues.map((issue) => [issue.id, issue] as const), [changed.id, changed]]);
  const subIssuesOf = (id: IssueId): IssueId[] => [...byId.values()].filter(({ parentId }) => parentId === id).map((sub) => sub.id);
  for (const dependency of changed.dependsOn) {
    if (!byId.has(dependency)) return `${changed.id} can't depend on ${dependency}: there is no issue ${dependency}`;
    if (dependency === changed.id) return `${changed.id} can't depend on itself`;
    if (dependency === changed.parentId) return `${changed.id} can't depend on its parent ${dependency}: a parent closes only with its sub-issues`;
    if (byId.get(dependency)?.parentId === changed.id) return `${changed.id} can't depend on its sub-issue ${dependency}: a parent closes only with its sub-issues`;
  }
  if (changed.parentId !== null && byId.get(changed.parentId)?.dependsOn.includes(changed.id)) {
    return `${changed.id} can't be a sub-issue of ${changed.parentId}: ${changed.parentId} depends on it, and a parent closes only with its sub-issues`;
  }
  const waits = (id: IssueId): Wait[] => {
    const issue = byId.get(id);
    const parentId = issue?.parentId ?? null;
    return [
      ...(issue?.dependsOn ?? []).map((to): Wait => ({ to, as: "dependency" })),
      ...(parentId === null ? [] : (byId.get(parentId)?.dependsOn ?? []).map((to): Wait => ({ to, as: "parent's dependency", parentId }))),
      ...subIssuesOf(id).map((to): Wait => ({ to, as: "sub-issue" })),
    ];
  };
  for (const start of [changed.id, ...subIssuesOf(changed.id)]) {
    const cycle = pathBack(waits, start, start, new Set());
    if (cycle !== null) return `${changed.id} can't ${cycleCause(changed.id, start, cycle[0])}: that would close a cycle, ${[start, ...cycle.map(waitText)].join(" → ")}`;
  }
  return null;
}

type Wait = { to: IssueId; as: "dependency" | "sub-issue" } | { to: IssueId; as: "parent's dependency"; parentId: IssueId };

function cycleCause(changed: IssueId, start: IssueId, first: Wait): string {
  if (first.as === "dependency" && start === changed) return `depend on ${first.to}`;
  if (first.as === "parent's dependency") return start === changed ? `be a sub-issue of ${first.parentId}` : `depend on ${first.to}`;
  return "be changed so";
}

function waitText(wait: Wait): string {
  switch (wait.as) {
    case "dependency":
      return wait.to;
    case "parent's dependency":
      return `${wait.to} (${wait.parentId}'s dependency)`;
    case "sub-issue":
      return `${wait.to} (its sub-issue)`;
    default:
      return wait satisfies never;
  }
}

function pathBack(waits: (id: IssueId) => Wait[], from: IssueId, target: IssueId, seen: Set<IssueId>): [Wait, ...Wait[]] | null {
  for (const wait of waits(from)) {
    if (wait.to === target) return [wait];
    if (seen.has(wait.to)) continue;
    seen.add(wait.to);
    const rest = pathBack(waits, wait.to, target, seen);
    if (rest !== null) return [wait, ...rest];
  }
  return null;
}
