import { z } from "zod";
import { agentIdSchema, endedHowSchema } from "../agent/agent.ts";
import { issueDecisionSchema } from "../decision.ts";
import { issueIdSchema } from "../issue/issue.ts";
import { issueStatusSchema } from "../issue/status.ts";
import { prBadgeSchema, prChangeSchema } from "../verdict/pr.ts";
import { filedWhenSchema } from "../verdict/rounds/follow-up.ts";
import { commentSchema } from "./comment.ts";
import { lineEventSchema } from "./log-event.ts";
import { roundSchema } from "./round.ts";

const at = z.number();
export const entrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("created"), at, followUpOf: z.object({ issueId: issueIdSchema, when: filedWhenSchema }).nullable() }),
  z.object({ kind: z.literal("logged"), at, event: lineEventSchema }),
  z.object({ kind: z.literal("agent-started"), at, agentId: agentIdSchema }),
  z.object({ kind: z.literal("agent-ended"), at, agentId: agentIdSchema, how: endedHowSchema }),
  z.object({ kind: z.literal("round"), round: roundSchema }),
  z.object({ kind: z.literal("decision"), decision: issueDecisionSchema }),
  z.object({ kind: z.literal("comment"), comment: commentSchema }),
  z.object({ kind: z.literal("pr"), at, pr: prBadgeSchema, changes: z.array(prChangeSchema) }),
  z.object({
    kind: z.literal("thread"),
    at,
    agentId: agentIdSchema,
    event: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("reported-back"), lastAnswer: z.string().nullable() }),
      z.object({ kind: z.literal("answered"), lastAnswer: z.string().nullable() }),
      z.object({ kind: z.literal("failed"), error: z.string().nullable() }),
      z.object({ kind: z.literal("needs-input"), question: z.string() }),
    ]),
  }),
  z.object({ kind: z.literal("follow-up"), at, issueId: issueIdSchema, when: filedWhenSchema }),
  z.object({ kind: z.literal("unblocked"), at, by: issueIdSchema }),
  z.object({ kind: z.literal("moved"), at, status: issueStatusSchema }),
]);
export type Entry = z.infer<typeof entrySchema>;

export function timeOf(entry: Entry): number {
  switch (entry.kind) {
    case "round":
      return entry.round.handed.at;
    case "decision":
      return entry.decision.at;
    case "comment":
      return entry.comment.at;
    case "created":
    case "logged":
    case "moved":
    case "agent-started":
    case "agent-ended":
    case "pr":
    case "thread":
    case "follow-up":
    case "unblocked":
      return entry.at;
    default:
      return entry satisfies never;
  }
}

export type Filter = "all" | "rounds" | "discussion";

export function shownIn(filter: Filter, entry: Entry): boolean {
  switch (filter) {
    case "all":
      return true;
    case "rounds":
      return entry.kind === "round";
    case "discussion":
      return entry.kind === "decision" || entry.kind === "comment";
    default:
      return filter satisfies never;
  }
}

export type CardEntry = Extract<Entry, { kind: "round" | "decision" | "comment" }>;

export type RowEntry = Exclude<Entry, CardEntry>;

export const isCard = (entry: Entry): entry is CardEntry => entry.kind === "round" || entry.kind === "decision" || entry.kind === "comment";
