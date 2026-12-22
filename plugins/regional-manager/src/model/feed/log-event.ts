import { z } from "zod";
import { closedAsSchema, issueIdSchema, restSchema, type Issue, type IssueId } from "../issue/issue.ts";
import { issueStatusSchema, type IssueStatus, type IssueView } from "../issue/status.ts";

const editedFieldSchema = z.enum(["kind", "title", "description", "brief", "criteria", "verifier", "reviewer", "jira"]);
type EditedField = z.infer<typeof editedFieldSchema>;

const LINE_EVENTS = [
  z.object({ kind: z.literal("edited"), fields: z.array(editedFieldSchema).min(1) }),
  z.object({ kind: z.literal("rested"), rest: restSchema }),
  z.object({ kind: z.literal("closed"), as: closedAsSchema }),
  z.object({ kind: z.literal("reopened") }),
  z.object({ kind: z.literal("accepted") }),
  z.object({ kind: z.literal("parent-set"), parentId: issueIdSchema.nullable() }),
  z.object({ kind: z.literal("dependency-added"), on: issueIdSchema }),
  z.object({ kind: z.literal("dependency-removed"), on: issueIdSchema }),
  z.object({ kind: z.literal("reworded"), was: z.string(), now: z.string() }),
  z.object({ kind: z.literal("log-began") }),
] as const;

export const lineEventSchema = z.discriminatedUnion("kind", LINE_EVENTS);

export const logEventSchema = z.discriminatedUnion("kind", [
  ...LINE_EVENTS,
  z.object({ kind: z.literal("status"), status: issueStatusSchema }),
]);
export type LogEvent = z.infer<typeof logEventSchema>;

export type Logged = { at: number; event: LogEvent };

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

export type Rewording = { was: number; now: number };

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

export function statusMoves(last: ReadonlyMap<IssueId, IssueStatus>, views: readonly Pick<IssueView, "issue" | "status">[]): { issueId: IssueId; status: IssueStatus }[] {
  return views.filter(({ issue, status }) => last.get(issue.id) !== status).map(({ issue, status }) => ({ issueId: issue.id, status }));
}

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

function closeChanges(was: Issue["closed"], now: Issue["closed"]): LogEvent[] {
  if (now === null) return was === null ? [] : [{ kind: "reopened" }];
  return was !== null && was.as === now.as && was.at === now.at ? [] : [{ kind: "closed", as: now.as }];
}
