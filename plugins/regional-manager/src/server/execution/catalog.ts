// What bb can run where a thread will run: its providers, and a provider's models, read by bb's own
// routing (an environment, a machine, or neither for bb's primary machine). One read per question,
// so a refusal and a verifier's choice see the same catalog.
import type { BbPluginApi, PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../error-text.ts";
import { executionOf, runnableText, type CatalogModel, type CatalogRouting, type Execution, type ExecutionFacts, type RequestedExecution } from "../../model/agent/execution.ts";

type Providers = BbPluginApi["sdk"]["providers"];
type Catalog = Awaited<ReturnType<Providers["models"]>>;

/** The parts of bb a catalog read uses, down to the fields it reads. */
export type CatalogBb = {
  log: Pick<PluginLogger, "warn">;
  sdk: {
    providers: {
      list(args: CatalogRouting): Promise<Pick<Awaited<ReturnType<Providers["list"]>>[number], "id" | "available">[]>;
      models(args: CatalogRouting & { providerId: string }): Promise<{ modelLoadError: Catalog["modelLoadError"]; models: CatalogModel[] }>;
    };
  };
};

/**
 * The execution requested, resolved where `routing` points, or why not and what bb can run there.
 * Two catalog reads when it runs; a refusal adds one models read per other available provider.
 */
export async function resolvedExecution(bb: CatalogBb, routing: CatalogRouting, requested: RequestedExecution): Promise<Execution | { refused: string }> {
  const facts = await executionFacts(bb, routing, requested.providerId);
  const resolved = executionOf(requested, facts);
  if (!("refused" in resolved)) return resolved;
  return { refused: `${resolved.refused} ${runnableText(await runnableThere(bb, routing, requested.providerId, facts))}` };
}

/** The providers bb lists as available where `routing` points and loads models of there. why the models: bb lists one whose executable is missing as available. */
async function runnableThere(bb: CatalogBb, routing: CatalogRouting, requestedId: string, { providers, models }: ExecutionFacts): Promise<string[]> {
  const loaded = await Promise.all(
    providers.filter(({ available }) => available).map(async ({ id }) => ((id === requestedId ? models : await modelsOf(bb, routing, id)).length > 0 ? [id] : [])),
  );
  return loaded.flat();
}

/** The providers bb lists where `routing` points, and `providerId`'s models there. */
export async function executionFacts(bb: CatalogBb, routing: CatalogRouting, providerId: string): Promise<ExecutionFacts> {
  const [providers, models] = await Promise.all([bb.sdk.providers.list(routing), modelsOf(bb, routing, providerId)]);
  return { providers, models };
}

/** The provider's models where `routing` points, or none when bb can't load them there: that provider is then passed over, with a warning. */
export async function modelsOf(bb: CatalogBb, routing: CatalogRouting, providerId: string): Promise<CatalogModel[]> {
  try {
    return loaded(providerId, await bb.sdk.providers.models({ ...routing, providerId })).models;
  } catch (error) {
    bb.log.warn(`Nothing runs on ${providerId} there: ${messageOf(error)}`);
    return [];
  }
}

/**
 * The provider's catalog as bb listed it, refused with bb's reason when bb couldn't load its models.
 * why refused though bb may list some then: they are the provider's fallbacks, which a thread there
 * may not run.
 */
export function loaded<T extends Pick<Catalog, "modelLoadError">>(providerId: string, catalog: T): T {
  const error = catalog.modelLoadError;
  if (error === null) return catalog;
  throw new Error(`bb can't load ${providerId}'s models there (${error.code}${error.detail === null ? "" : `: ${error.detail}`}).`);
}
