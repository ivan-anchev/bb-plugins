import { z } from "zod";
import { agentIdSchema } from "../agent/agent.ts";
import { answerSchema } from "../decision.ts";
import { issueIdSchema } from "../issue/issue.ts";
import { commentIdSchema } from "./comment-id.ts";


export const submissionIdSchema = z.string().regex(/^[0-9a-f]{32}$/, "A submission id is 32 hex digits").brand<"submissionId">();
export type SubmissionId = z.infer<typeof submissionIdSchema>;

export const commentTextSchema = answerSchema;

export const commentAuthorSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({ kind: z.literal("manager") }),
  z.object({ kind: z.literal("agent"), agentId: agentIdSchema }),
]);
export type CommentAuthor = z.infer<typeof commentAuthorSchema>;

export const commentSchema = z.object({
  id: commentIdSchema,
  issueId: issueIdSchema,
  at: z.number(),
  text: commentTextSchema,
  replyTo: commentIdSchema.nullable(),
  author: commentAuthorSchema,
});
export type Comment = z.infer<typeof commentSchema>;

export function firstLine(text: string): string {
  const line = text.split(/\r?\n|\u2028|\u2029/, 1)[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}
