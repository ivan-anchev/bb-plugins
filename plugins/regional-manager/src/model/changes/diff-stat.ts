import { z } from "zod";

const countSchema = z.number().int().nonnegative();

export const diffStatSchema = z.object({ additions: countSchema, deletions: countSchema, fileCount: countSchema });
export type DiffStat = z.infer<typeof diffStatSchema>;

export const hasChanges = (stat: DiffStat): boolean => stat.fileCount > 0;
