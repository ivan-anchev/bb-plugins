import type { EnvironmentProvider, PlacementFacts } from "../../model/agent/agent.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Store } from "../store/store.ts";
import { listedThreads } from "./threads.ts";

export type EnvironmentThread = { id: string; environmentId: string | null; archivedAt: number | null; deletedAt: number | null };

type DefaultBranchBb = {
  sdk: {
    threads: { list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<EnvironmentThread[]> };
    environments: { get(args: { environmentId: string }): Promise<{ defaultBranch: string | null }> };
  };
};

type PlacementFactsBb = DefaultBranchBb & { sdk: { environments: { listProviders(): Promise<readonly EnvironmentProvider[]> } } };

export function defaultBranchReader(bb: DefaultBranchBb, store: Pick<Store, "coordinator">) {
  return async (id: CoordinatorId): Promise<string | null> => {
    const coordinator = store.coordinator(id);
    if (coordinator === null) throw new Error(`No regional manager ${id}.`);
    const environmentId = (await listedThreads(bb, [coordinator.workThreadId])).get(coordinator.workThreadId)?.environmentId ?? null;
    return environmentId === null ? null : (await bb.sdk.environments.get({ environmentId })).defaultBranch;
  };
}

export function placementFactsReader(bb: PlacementFactsBb, store: Pick<Store, "coordinator">) {
  const defaultBranch = defaultBranchReader(bb, store);
  return async (id: CoordinatorId): Promise<PlacementFacts> => {
    const [providers, branch] = await Promise.all([bb.sdk.environments.listProviders(), defaultBranch(id)]);
    return { providers, defaultBranch: branch };
  };
}

export type EnvironmentsBb = { sdk: { environments: { get(args: { environmentId: string }): Promise<{ status: string }> } } };

export async function environmentGone(bb: EnvironmentsBb, environmentId: string): Promise<boolean> {
  return (await bb.sdk.environments.get({ environmentId })).status === "destroyed";
}
