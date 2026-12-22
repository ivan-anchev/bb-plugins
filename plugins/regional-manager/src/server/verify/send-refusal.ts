import { z } from "zod";

const REFUSALS = [
  { status: 404, code: "thread_not_found" },
  { status: 409, code: "thread_not_writable" },
  { status: 400, code: "parent_thread_invalid" },
] as const;

const bbHttpErrorSchema = z.object({ status: z.number(), code: z.string(), message: z.string() });

export function refusalOf(error: unknown): string | null {
  const answer = bbHttpErrorSchema.safeParse(error);
  if (!answer.success) return null;
  const { status, code, message } = answer.data;
  return REFUSALS.some((refusal) => refusal.status === status && refusal.code === code) ? message : null;
}

export function refusedCompaction(error: unknown): boolean {
  const answer = bbHttpErrorSchema.safeParse(error);
  return answer.success && (answer.data.status === 409 || answer.data.status === 400);
}
