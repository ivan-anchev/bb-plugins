import type { Agent } from "../../../model/agent/agent.ts";
import type { Store } from "../../store/store.ts";

export type ThreadRef = { id: string; originPluginId: string | null };

type HolderStore = Pick<Store, "roleOfThread" | "agent">;

export function holderOfThread(pluginId: string, store: HolderStore, thread: ThreadRef): (Agent & { threadId: string }) | null {
  if (thread.originPluginId !== pluginId) return null;
  const role = store.roleOfThread(thread.id);
  return role?.kind === "agent" ? holding(store, role.coordinatorId, role.agentId) : null;
}

export function holding(store: Pick<Store, "agent">, coordinatorId: Agent["coordinatorId"], id: Agent["id"]): (Agent & { threadId: string }) | null {
  const agent = store.agent(coordinatorId, id);
  return agent !== null && agent.ended === null && agent.threadId !== null ? { ...agent, threadId: agent.threadId } : null;
}
