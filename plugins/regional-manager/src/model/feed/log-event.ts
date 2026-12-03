// What an issue's log holds (migrations.ts issue_log): what has no other home. Its plan's changes,
// written by the store's one plan writer as it applies them (issues-store.ts updateIssue); each
// status the plugin observed the issue move to, as the views read after every change and on the
// tick say (view-watch.ts); and, for an issue filed before the log, where it began.
import { z } from "zod";
import { closedAsSchema, issueIdSchema, restSchema, type Issue, type IssueId } from "../issue/issue.ts";
import { issueStatusSchema, type IssueStatus, type IssueView } from "../issue/status.ts";

/** The plan's fields an edit names, as the feed names them. */
const editedFieldSchema = z.enum(["kind", "title", "description", "brief", "criteria", "verifier", "reviewer", "jira"]);
type EditedField = z.infer<typeof editedFieldSchema>;

/** What the feed shows of a log as a line of its own: every kind but a status, which it shows on a moment (feed.ts attachStatuses). */
const LINE_EVENTS = [
  z.object({ kind: z.literal("edited"), fields: z.array(editedFieldSchema).min(1) }),
  z.object({ kind: z.literal("rested"), rest: restSchema }),
  z.object({ kind: z.literal("closed"), as: closedAsSchema }),
  z.object({ kind: z.literal("reopened") }),
  /** The manager accepted its failed verdict as it is, into In review (issues.ts statusEdit); its reason is a decision recorded with it. */
  z.object({ kind: z.literal("accepted") }),
  /** Made a sub-issue of `parentId`, or top-level (null). */
  z.object({ kind: z.literal("parent-set"), parentId: issueIdSchema.nullable() }),
  z.object({ kind: z.literal("dependency-added"), on: issueIdSchema }),
  z.object({ kind: z.literal("dependency-removed"), on: issueIdSchema }),
  /**
   * The manager said a criterion's words `was` now read `now`: one criterion reworded, so a verdict
   * on the earlier words is still its own (done-when.ts). why named, never guessed: an inserted
   * criterion can share most of a reworded one's words, and only the manager knows which is which.
   */
  z.object({ kind: z.literal("reworded"), was: z.string(), now: z.string() }),
  /** The log began here: an issue filed before it has nothing earlier. */
  z.object({ kind: z.literal("log-began") }),
] as const;

export const lineEventSchema = z.discriminatedUnion("kind", LINE_EVENTS);

export const logEventSchema = z.discriminatedUnion("kind", [
  ...LINE_EVENTS,
  /** The plugin observed the issue's status move to `status`: never derived from the other rows, only seen. */
  z.object({ kind: z.literal("status"), status: issueStatusSchema }),
]);
export type LogEvent = z.infer<typeof logEventSchema>;

/** A row of an issue's log: what happened, and when. */
export type Logged = { at: number; event: LogEvent };

/**
 * What an edit changed of the issue's plan, `was` as stored and `now` as it will be, in a fixed
 * order: the fields edited, where it rests, its close or reopening, its parent, then each dependency
 * added and removed. Nothing for an edit that changes nothing. A dependency moved in the list is
 * neither added nor removed.
 */
export function planChanges(was: Issue, now: Issue): LogEvent[] {
  const fields = EDITED.filter(([, changed]) => changed(was, now)).map(([field]) => field);
  return [
    ...(fields.length > 0 ? [{ kind: "edited", fields } as const] : []),
    ...(was.rest !== now.rest ? [{ kind: "rested", rest: now.rest } as const] : []),
    ...closeChanges(was.closed, now.closed),
    ...(was.parentId !== now.parentId ? [{ kind: "parent-set", parentId: now.parentId } as const] : []),
    ...now.dependsOn.filter((id) => !was.dependsOn.includes(id)).map((on) => ({ kind: "dependency-added", on }) as const),
    ...was.dependsOn.filter((id) => !now.dependsOn.includes(id)).map((on) => ({ kind: "dependency-removed", on }) as const),
  ];
}

/** A rewording an edit names: criterion `was` of the criteria before it reads now as criterion `now` of those after, each counted from 1. */
export type Rewording = { was: number; now: number };

/**
 * The log's account of an edit's `rewordings` of the criteria `was` into `now`, or why one isn't a
 * rewording: a place that names no criterion, a place named twice, or words that didn't change, are
 * still a criterion after it, or were one before it.
 */
export function rewordedEvents(was: readonly string[], now: readonly string[], rewordings: readonly Rewording[]): LogEvent[] | { refused: string } {
  const named = (places: number[]) => new Set(places).size < places.length;
  if (named(rewordings.map((one) => one.was)) || named(rewordings.map((one) => one.now))) return { refused: "Name each criterion in one rewording at most" };
  const events: LogEvent[] = [];
  for (const { was: from, now: to } of rewordings) {
    const [before, after] = [was[from - 1], now[to - 1]];
    if (before === undefined) return { refused: `Criterion ${from} isn't among the criteria before this edit (${was.length})` };
    if (after === undefined) return { refused: `Criterion ${to} isn't among the criteria after this edit (${now.length})` };
    if (now.includes(before)) return { refused: `Criterion ${from}'s words are still a criterion, so it wasn't reworded` };
    if (was.includes(after)) return { refused: `Criterion ${to}'s words were already a criterion, so they reword none` };
    events.push({ kind: "reworded", was: before, now: after });
  }
  return events;
}

/** Each issue whose status in `views` is not the last one logged for it (`last`; absent: none logged yet), with that status. */
export function statusMoves(last: ReadonlyMap<IssueId, IssueStatus>, views: readonly Pick<IssueView, "issue" | "status">[]): { issueId: IssueId; status: IssueStatus }[] {
  return views.filter(({ issue, status }) => last.get(issue.id) !== status).map(({ issue, status }) => ({ issueId: issue.id, status }));
}

/** Each field the feed names, and whether an edit changed it. why JSON for the criteria, verifier, reviewer and Jira ticket: they are compared whole, as they are stored. */
const EDITED: readonly (readonly [EditedField, (was: Issue, now: Issue) => boolean])[] = [
  ["kind", (was, now) => was.kind !== now.kind],
  ["title", (was, now) => was.title !== now.title],
  ["description", (was, now) => was.description !== now.description],
  ["brief", (was, now) => was.brief !== now.brief],
  ["criteria", (was, now) => JSON.stringify(was.doneCriteria) !== JSON.stringify(now.doneCriteria)],
  ["verifier", (was, now) => JSON.stringify(was.verifier) !== JSON.stringify(now.verifier)],
  ["reviewer", (was, now) => JSON.stringify(was.reviewer) !== JSON.stringify(now.reviewer)],
  ["jira", (was, now) => JSON.stringify(was.jira) !== JSON.stringify(now.jira)],
];

/** A close (a new one, or closed again another way or at another time), or a reopening. */
function closeChanges(was: Issue["closed"], now: Issue["closed"]): LogEvent[] {
  if (now === null) return was === null ? [] : [{ kind: "reopened" }];
  return was !== null && was.as === now.as && was.at === now.at ? [] : [{ kind: "closed", as: now.as }];
}
