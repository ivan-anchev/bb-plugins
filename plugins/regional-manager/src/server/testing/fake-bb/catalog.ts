import type { CatalogModel, CatalogRouting } from "../../../model/agent/execution.ts";
import type { CatalogBb } from "../../execution/catalog.ts";
import { bbHttpError } from "../helpers.ts";
import type { FakeExecution, FakeThread, SpawnArgs } from "../fake-threads.ts";

export const BB_DEFAULT = { providerId: "codex", model: "gpt-default" };

export function runsOn(args: SpawnArgs, parent: FakeThread | null): { providerId: string; execution: FakeExecution } {
  const { executionInputSources: sources } = args;
  const counted = <V>(field: keyof NonNullable<typeof sources>, value: V | undefined): V | null => (value !== undefined && (sources === undefined || sources[field] !== undefined) ? value : null);
  return {
    providerId: counted("providerId", args.providerId) ?? BB_DEFAULT.providerId,
    execution: {
      model: counted("model", args.model) ?? BB_DEFAULT.model,
      reasoningLevel: counted("reasoningLevel", args.reasoningLevel) ?? "medium",
      serviceTier: counted("serviceTier", args.serviceTier) ?? "default",
      permissionMode: counted("permissionMode", args.permissionMode) ?? parent?.execution?.permissionMode ?? "auto",
    },
  };
}

type FakeProvider = { id: string; available: boolean; models: CatalogModel[] | null; selectedOnly?: CatalogModel[]; fallback?: CatalogModel[] };

const LEVEL_ORDER = ["none", "low", "medium", "high", "xhigh", "ultracode", "max", "ultra"];

function reconciledLevel(previous: string, entry: CatalogModel): string {
  const supported = entry.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort);
  const effective = previous === "ultracode" ? "xhigh" : previous;
  if (supported.length === 0 || supported.includes(previous)) return previous;
  if (supported.includes(effective)) return effective;
  const rank = (level: string): number => LEVEL_ORDER.indexOf(level);
  const from = rank(effective) === -1 ? rank("medium") : rank(effective);
  const [nearest] = supported.filter((level) => rank(level) !== -1).sort((a, b) => Math.abs(rank(a) - from) - Math.abs(rank(b) - from) || rank(b) - rank(a));
  return nearest ?? (supported.includes(entry.defaultReasoningEffort) ? entry.defaultReasoningEffort : (supported[0] ?? previous));
}

export const levels = (...efforts: string[]): CatalogModel["supportedReasoningEfforts"] => efforts.map((reasoningEffort) => ({ reasoningEffort }));

const PROVIDERS: FakeProvider[] = [
  {
    id: "claude-code",
    available: true,
    models: [
      { model: "opus", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: levels("low", "medium", "high", "max") },
      { model: "sonnet", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: levels("low", "medium", "high") },
    ],
  },
  { id: "codex", available: true, models: [{ model: "gpt-default", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "medium", "high", "xhigh") }] },
];

export type FakeCatalog = ReturnType<typeof fakeCatalog>;

export function fakeCatalog() {
  const providers: { list: FakeProvider[]; inEnvironment: Map<string, FakeProvider[]>; holding: boolean; held: (() => void)[] } = {
    list: structuredClone(PROVIDERS),
    inEnvironment: new Map(),
    holding: false,
    held: [],
  };
  const providersAt = ({ environmentId }: CatalogRouting): FakeProvider[] => (environmentId === undefined ? undefined : providers.inEnvironment.get(environmentId)) ?? providers.list;

  function runOn(thread: FakeThread, model: string | undefined, reasoningLevel: string | undefined): void {
    const { execution } = thread;
    if (execution === null) throw new Error(`The fake keeps no model for ${thread.id}`);
    const provider = providersAt(thread.environmentId === null ? {} : { environmentId: thread.environmentId }).find(({ id }) => id === thread.providerId);
    const catalog = [...(provider?.models ?? []), ...(provider?.selectedOnly ?? [])];
    const next = catalog.find((entry) => entry.model === (model ?? execution.model));
    if (next === undefined) throw bbHttpError(400, "invalid_request", `Model "${model}" is not available in this thread's ${thread.providerId} model catalog. Choose a model offered by ${thread.providerId}; changing providers requires starting a new thread.`);
    const supported = next.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort);
    if (reasoningLevel !== undefined && !supported.includes(reasoningLevel)) throw bbHttpError(400, "invalid_request", `Reasoning level "${reasoningLevel}" is not supported by model "${next.model}". Supported reasoning levels: ${supported.join(", ")}.`);
    thread.execution = { ...execution, model: next.model, reasoningLevel: reasoningLevel ?? reconciledLevel(execution.reasoningLevel, next) };
  }

  const providersArea = {
    list: async (routing: CatalogRouting = {}) => providersAt(routing).map(({ id, available }) => ({ id, available })),
    async models({ providerId, ...routing }: CatalogRouting & { providerId?: string } = {}) {
      if (providerId === undefined) throw new Error("The plugin names the provider whose models it reads");
      const provider = providersAt(routing).find(({ id }) => id === providerId);
      if (providers.holding) await new Promise<void>((release) => providers.held.push(release));
      const described = (models: readonly CatalogModel[]) =>
        models.map((model) => ({ ...model, displayName: `${model.model} (display)`, description: `The ${model.model} model`, supportedReasoningEfforts: model.supportedReasoningEfforts.map((level) => ({ ...level, description: `${level.reasoningEffort} reasoning` })) }));
      if (provider?.models == null && provider?.fallback !== undefined) return { modelLoadError: { code: "timeout", detail: "Timed out loading models", providerId }, models: described(provider.fallback), selectedOnlyModels: [] };
      if (provider?.models == null) return { modelLoadError: { code: "auth_required", detail: null, providerId }, models: [], selectedOnlyModels: [] };
      return { modelLoadError: null, models: described(provider.models), selectedOnlyModels: described(provider.selectedOnly ?? []) };
    },
  } satisfies CatalogBb["sdk"]["providers"];

  return { providers, providersArea, runOn };
}
