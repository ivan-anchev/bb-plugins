// Tests only: what bb runs threads on: the providers it lists, everywhere or in one environment,
// their models and reasoning levels, and how it picks and changes a thread's.
import type { CatalogModel, CatalogRouting } from "../../../model/agent/execution.ts";
import type { CatalogBb } from "../../execution/catalog.ts";
import { bbHttpError } from "../helpers.ts";
import type { FakeExecution, FakeThread, SpawnArgs } from "../fake-threads.ts";

/** What bb runs a spawn on when it names no provider or model that bb counts. */
export const BB_DEFAULT = { providerId: "codex", model: "gpt-default" };

/**
 * What bb runs a spawn on, by bb's rule for a create: a requested field counts only when its
 * `executionInputSources` entry is set, or the spawn has none. An uncounted permission mode is the
 * parent's, as bb gives a child; any other uncounted field gets bb's default. why not bb's fallback
 * to a parent's provider and model: the plugin must not rely on it.
 */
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

/**
 * A provider bb can run in every environment, with its models (null: bb can't load them), and those
 * its pickers show only once selected or searched for (an alias such as sonnet): none unless a test
 * sets them. `fallback`: the models it declares to fall back on, which bb lists, as its load timed
 * out, while it can't load the rest; none: bb can't load them as no one is signed in, and lists none.
 */
type FakeProvider = { id: string; available: boolean; models: CatalogModel[] | null; selectedOnly?: CatalogModel[]; fallback?: CatalogModel[] };

/** The reasoning levels bb knows, lowest first (reasoningLevelValues, bb 0.52). */
const LEVEL_ORDER = ["none", "low", "medium", "high", "xhigh", "ultracode", "max", "ultra"];

/**
 * The level a thread at `previous` runs at on the model `entry` an update moves it to with no level
 * of its own, as bb reconciles it (reconcileReasoningLevel, bb 0.52): `previous`, where the model
 * lists it (ultracode as xhigh); else the listed level nearest it, the higher on a tie; else the
 * model's default; a model that lists none keeps it.
 */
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

/** The reasoning levels a model lists in bb's catalog, lowest first. */
export const levels = (...efforts: string[]): CatalogModel["supportedReasoningEfforts"] => efforts.map((reasoningEffort) => ({ reasoningEffort }));

/** The providers bb has unless a test changes them: Claude Code, as the composer picks it, and Codex, whose default is low, as bb lists Codex models. */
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
  /**
   * The providers bb lists, in its order; a test may replace them. `inEnvironment`: what bb lists
   * instead in an environment it names, as a machine with other providers or models; every other
   * place lists `list`. Set `holding` to keep each answer of a provider's models, as read when
   * called, until the test calls its release in `held`.
   */
  const providers: { list: FakeProvider[]; inEnvironment: Map<string, FakeProvider[]>; holding: boolean; held: (() => void)[] } = {
    list: structuredClone(PROVIDERS),
    inEnvironment: new Map(),
    holding: false,
    held: [],
  };
  const providersAt = ({ environmentId }: CatalogRouting): FakeProvider[] => (environmentId === undefined ? undefined : providers.inEnvironment.get(environmentId)) ?? providers.list;

  /** bb's override of the model and reasoning level a thread runs on, as it validates them against the thread's catalog where it runs. */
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

  // why satisfies, and an optional provider: bb's SDK takes either call without arguments, and the plugin always names the provider.
  const providersArea = {
    list: async (routing: CatalogRouting = {}) => providersAt(routing).map(({ id, available }) => ({ id, available })),
    async models({ providerId, ...routing }: CatalogRouting & { providerId?: string } = {}) {
      if (providerId === undefined) throw new Error("The plugin names the provider whose models it reads");
      const provider = providersAt(routing).find(({ id }) => id === providerId);
      if (providers.holding) await new Promise<void>((release) => providers.held.push(release));
      // As bb does, each model comes with the name and description its pickers show, and each of its levels with one.
      const described = (models: readonly CatalogModel[]) =>
        models.map((model) => ({ ...model, displayName: `${model.model} (display)`, description: `The ${model.model} model`, supportedReasoningEfforts: model.supportedReasoningEfforts.map((level) => ({ ...level, description: `${level.reasoningEffort} reasoning` })) }));
      // As bb does, a load that timed out lists the provider's fallback models with its error (listFallbackModelsForLoadError).
      if (provider?.models == null && provider?.fallback !== undefined) return { modelLoadError: { code: "timeout", detail: "Timed out loading models", providerId }, models: described(provider.fallback), selectedOnlyModels: [] };
      if (provider?.models == null) return { modelLoadError: { code: "auth_required", detail: null, providerId }, models: [], selectedOnlyModels: [] };
      return { modelLoadError: null, models: described(provider.models), selectedOnlyModels: described(provider.selectedOnly ?? []) };
    },
  } satisfies CatalogBb["sdk"]["providers"];

  return { providers, providersArea, runOn };
}
