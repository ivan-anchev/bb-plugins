import { z } from "zod";

export const memoryFileSchema = z
  .string()
  .refine(isMarkdownInside, "A memory file is a .md path inside the memory folder, such as NOTES.md or notes/api.md")
  .brand<"MemoryFile">();
export type MemoryFile = z.infer<typeof memoryFileSchema>;

export const memoryVersionSchema = z.string().min(1).nullable();
export type MemoryVersion = z.infer<typeof memoryVersionSchema>;

export const memoryContentSchema = z.string().max(100_000, "A memory file holds at most 100,000 characters");

const memoryTextSchema = z.object({ content: z.string(), version: z.string() });
export type MemoryText = z.infer<typeof memoryTextSchema>;

export const memoryRevisionSchema = z.number().int().positive();
export type MemoryRevision = z.infer<typeof memoryRevisionSchema>;

export const memorySnapshotSchema = z.object({ text: memoryTextSchema.nullable(), revision: memoryRevisionSchema });
export type MemorySnapshot = z.infer<typeof memorySnapshotSchema>;

export const writeOutcomeSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("saved"), version: z.string(), revision: memoryRevisionSchema }),
  z.object({ outcome: z.literal("conflict"), current: memorySnapshotSchema }),
]);
export type WriteOutcome = z.infer<typeof writeOutcomeSchema>;

function isMarkdownInside(name: string): boolean {
  return name.endsWith(".md") && !/[\\:]/.test(name) && name.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

const PREVIEW_LENGTH = 1_000;

export const previewOf = (content: string): string => content.slice(0, PREVIEW_LENGTH);
