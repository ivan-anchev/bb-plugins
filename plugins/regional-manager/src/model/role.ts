import { z } from "zod";
import { agentIdSchema } from "./agent/agent.ts";
import { issueIdSchema } from "./issue/issue.ts";
import { checkIdSchema } from "./verdict/check.ts";

export const coordinatorIdSchema = z.uuid().brand<"coordinatorId">();
export type CoordinatorId = z.infer<typeof coordinatorIdSchema>;

export const roleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("coordinator"), coordinatorId: coordinatorIdSchema }),
  z.object({ kind: z.literal("chat"), coordinatorId: coordinatorIdSchema, deskId: z.string().min(1) }),
  z.object({ kind: z.literal("agent"), coordinatorId: coordinatorIdSchema, agentId: agentIdSchema }),
  z.object({ kind: z.literal("verifier"), coordinatorId: coordinatorIdSchema, issueId: issueIdSchema, checkId: checkIdSchema }),
  z.object({ kind: z.literal("reviewer"), coordinatorId: coordinatorIdSchema, issueId: issueIdSchema, checkId: checkIdSchema }),
]);

export type CheckerRole = Extract<Role, { kind: "verifier" | "reviewer" }>;
export type Role = z.infer<typeof roleSchema>;

export const ticketMetadataSchema = z.object({ ticket: z.string() });
