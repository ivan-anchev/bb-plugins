import type { BbPluginApi, PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../error-text.ts";
import { executionOf, runnableText, type CatalogModel, type CatalogRouting, type Execution, type ExecutionFacts, type RequestedExecution } from "../../model/agent/execution.ts";

type Providers = BbPluginApi["sdk"]["providers"];
type Catalog = Awaited<ReturnType<Providers["models"]>>;

export type CatalogBb = {
  log: Pick<PluginLogger, "warn">;
  sdk: {
    providers: {
      list(args: CatalogRouting): Promise<Pick<Awaited<ReturnType<Providers["list"]>>[number], "id" | "available">[]>;
      models(args: CatalogRouting & { providerId: string }): Promise<{ modelLoadError: Catalog["modelLoadError"]; models: CatalogModel[] }>;
    };
  };
};

export async function resolvedExecution(bb: CatalogBb, routing: CatalogRouting, requested: RequestedExecution): Promise<Execution | { refused: string }> {
  const facts = await executionFacts(bb, routing, requested.providerId);
  const resolved = executionOf(requested, facts);
  if (!("refused" in resolved)) return resolved;
  return { refused: `${resolved.refused} ${runnableText(await runnableThere(bb, routing, requested.providerId, facts))}` };
}

async function runnableThere(bb: CatalogBb, routing: CatalogRouting, requestedId: string, { providers, models }: ExecutionFacts): Promise<string[]> {
  const loaded = await Promise.all(
    providers.filter(({ available }) => available).map(async ({ id }) => ((id === requestedId ? models : await modelsOf(bb, routing, id)).length > 0 ? [id] : [])),
  );
  return loaded.flat();
}

export async function executionFacts(bb: CatalogBb, routing: CatalogRouting, providerId: string): Promise<ExecutionFacts> {
  const [providers, models] = await Promise.all([bb.sdk.providers.list(routing), modelsOf(bb, routing, providerId)]);
  return { providers, models };
}

export async function modelsOf(bb: CatalogBb, routing: CatalogRouting, providerId: string): Promise<CatalogModel[]> {
  try {
    return loaded(providerId, await bb.sdk.providers.models({ ...routing, providerId })).models;
  } catch (error) {
    bb.log.warn(`Nothing runs on ${providerId} there: ${messageOf(error)}`);
    return [];
  }
}

export function loaded<T extends Pick<Catalog, "modelLoadError">>(providerId: string, catalog: T): T {
  const error = catalog.modelLoadError;
  if (error === null) return catalog;
  throw new Error(`bb can't load ${providerId}'s models there (${error.code}${error.detail === null ? "" : `: ${error.detail}`}).`);
}
