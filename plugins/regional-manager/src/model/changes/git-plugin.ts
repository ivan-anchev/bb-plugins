import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { DiffStat } from "./diff-stat.ts";

export const GIT_PLUGIN = "bb--git";

const MAX_PATCH_KEYS = 50;

const count = z.number().int().min(0);

const checkoutRowSchema = z.union([
  z.object({ kind: z.literal("branch"), branchName: z.string().min(1), headSha: z.string().min(1).nullable() }).transform(({ branchName, headSha }) => ({ branch: branchName, headSha })),
  z.object({ kind: z.literal("detached"), headSha: z.string().min(1).nullable() }).transform(({ headSha }) => ({ branch: null, headSha })),
  z.object({ kind: z.string() }).transform(() => ({ branch: null, headSha: null })),
]);

const allChangesSchema = z
  .object({ insertions: count, deletions: count, fileCount: count })
  .transform(({ insertions, deletions, fileCount }): DiffStat => ({ additions: insertions, deletions, fileCount }))
  .nullable()
  .catch(null);

const mergeBaseSchema = z
  .object({ mergeBaseBranch: z.string().min(1) })
  .transform(({ mergeBaseBranch }) => mergeBaseBranch)
  .nullable()
  .catch(null);

const unreadableRow = z.object({ outcome: z.string() }).transform(({ outcome }) => ({ outcome: "unreadable" as const, answered: outcome }));

export const statusRowSchema = z.union([
  z.object({
    outcome: z.literal("available"),
    workspace: z.object({
      checkout: checkoutRowSchema,
      workingTree: z.object({ fileCount: count, files: z.array(z.object({ path: z.string(), status: z.string() })) }),
      allChanges: allChangesSchema,
      mergeBase: mergeBaseSchema,
    }),
  }),
  z.object({ outcome: z.literal("not_applicable") }),
  z.object({ outcome: z.literal("unavailable"), failure: z.object({ message: z.string() }) }),
  z.object({ outcome: z.literal("failed"), message: z.string() }),
  unreadableRow,
]);
export type StatusRow = z.infer<typeof statusRowSchema>;

const changesTargetSchema = z.union([z.object({ type: z.literal("uncommitted") }), z.object({ type: z.literal("all"), mergeBaseBranch: z.string().min(1) })]);
export type ChangesTarget = z.infer<typeof changesTargetSchema>;

export const changesTargetOf = (mergeBaseBranch: string | null): ChangesTarget => (mergeBaseBranch === null ? { type: "uncommitted" } : { type: "all", mergeBaseBranch });

const changedFileSchema = z.object({
  path: z.string().min(1),
  previousPath: z.string().nullable(),
  changeKind: z.string(),
  additions: count,
  deletions: count,
  binary: z.boolean(),
  loadMode: z.enum(["auto", "on_demand", "too_large"]).catch("too_large"),
  revision: z.string().min(1),
});
export type ChangedFile = z.infer<typeof changedFileSchema>;

const patchSchema = z.object({ path: z.string(), patch: z.string(), truncated: z.boolean() });
export type FilePatch = z.infer<typeof patchSchema>;

export const filesReadSchema = z.union([
  z.object({ outcome: z.literal("available"), files: z.array(changedFileSchema), truncated: z.boolean(), shortstat: z.string(), initialPatches: z.array(patchSchema) }),
  z.object({ outcome: z.literal("not_applicable") }),
  z.object({ outcome: z.literal("unavailable"), failure: z.object({ message: z.string() }) }),
  unreadableRow,
]);

export const patchRowSchema = z.union([z.object({ outcome: z.literal("available"), patch: patchSchema }), z.object({ outcome: z.literal("not_applicable") }), z.object({ outcome: z.literal("unavailable"), failure: z.object({ message: z.string() }) }), unreadableRow]);

const IGNORE_WHITESPACE = false;

export const filesInput = (environmentId: string, target: ChangesTarget) => ({ environmentId, target, ignoreWhitespace: IGNORE_WHITESPACE });

export const patchKey = (environmentId: string, target: ChangesTarget, file: ChangedFile): string => JSON.stringify([environmentId, target, IGNORE_WHITESPACE, file.path, file.revision]);

export const gitPlugin = defineRpcContract({
  status: {
    input: z.object({ keys: z.array(z.string().min(1)).min(1).max(200) }),
    output: z.record(z.string(), z.unknown()),
    keyTags: (environmentId) => [`status:${environmentId}`],
  },
  files: {
    input: z.object({ environmentId: z.string().min(1), target: changesTargetSchema, ignoreWhitespace: z.boolean() }),
    output: z.unknown(),
    tags: ({ environmentId }) => [`files:${environmentId}`],
  },
  patches: {
    input: z.object({ keys: z.array(z.string().min(1)).min(1).max(MAX_PATCH_KEYS) }),
    output: z.record(z.string(), z.unknown()),
    keyTags: () => [],
  },
});
