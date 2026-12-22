import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { z } from "zod";

export const executionSchema = z.object({ providerId: z.string().min(1), model: z.string().min(1), reasoningLevel: z.string() });
export type Execution = z.infer<typeof executionSchema>;

export const modelRefSchema = executionSchema.pick({ providerId: true, model: true });
export type ModelRef = z.infer<typeof modelRefSchema>;

export const requestedExecutionSchema = z.object({
  providerId: z.string().trim().min(1).describe("The provider, as bb lists it: claude-code, codex, pi…"),
  model: z.string().trim().min(1).describe("A model of that provider, as its catalog in bb names it."),
  reasoningLevel: z
    .string()
    .optional()
    .describe("Left out: high; medium on a model that lists no high; the model's default on one that lists neither. A level named, even low, is used as named: name low only for a test or throwaway work."),
});
export type RequestedExecution = z.infer<typeof requestedExecutionSchema>;

type SdkCatalogModel = Awaited<ReturnType<BbPluginApi["sdk"]["providers"]["models"]>>["models"][number];

export type CatalogModel = Pick<SdkCatalogModel, "model" | "isDefault" | "defaultReasoningEffort"> & {
  supportedReasoningEfforts: readonly Pick<SdkCatalogModel["supportedReasoningEfforts"][number], "reasoningEffort">[];
};

export function pickedReasoningLevel({ defaultReasoningEffort, supportedReasoningEfforts }: CatalogModel): string {
  const listed = (level: string) => supportedReasoningEfforts.some(({ reasoningEffort }) => reasoningEffort === level);
  return PICKED_LEVELS.find(listed) ?? defaultReasoningEffort;
}

const PICKED_LEVELS = ["high", "medium"] as const;

export type ExecutionFacts = { providers: readonly { id: string; available: boolean }[]; models: readonly CatalogModel[] };

export function executionOf(requested: RequestedExecution, { providers, models }: ExecutionFacts): Execution | { refused: string } {
  const { providerId } = requested;
  if (!providers.some(({ id, available }) => id === providerId && available)) return { refused: `bb can't run ${providerId} there.` };
  if (models.length === 0) return { refused: `bb can't load ${providerId}'s models there.` };
  const model = models.find(({ model }) => model === requested.model);
  if (model === undefined) return { refused: `${providerId} has no model ${requested.model} there. Its models: ${models.map(modelText).join(", ")}.` };
  return { providerId, model: model.model, reasoningLevel: requested.reasoningLevel ?? pickedReasoningLevel(model) };
}

export const runnableText = (runnable: readonly string[]): string => (runnable.length === 0 ? "bb can run no provider there." : `bb can run: ${runnable.join(", ")}.`);

const modelText = ({ model, isDefault }: CatalogModel): string => (isDefault ? `${model} (default)` : model);

export const sameModel = (a: Pick<Execution, "providerId" | "model">, b: Pick<Execution, "providerId" | "model">): boolean => a.providerId === b.providerId && a.model === b.model;

export type CatalogRouting = { environmentId: string; hostId?: never } | { hostId: string; environmentId?: never } | { environmentId?: never; hostId?: never };

export function catalogRouting(environment: NewThreadRequest["environment"]): CatalogRouting {
  switch (environment.type) {
    case "reuse":
      return { environmentId: environment.environmentId };
    case "host":
      return environment.hostId === undefined ? {} : { hostId: environment.hostId };
    case "provider":
    case "project-default":
      return {};
    default:
      return environment satisfies never;
  }
}
