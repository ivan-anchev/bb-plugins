// The agent a bb thread event is about: the agent of this plugin whose thread it is, while that
// agent still holds its issue. Every watch of bb's thread events picks the agent by this one rule.
import type { Agent } from "../../../model/agent/agent.ts";
import type { Store } from "../../store/store.ts";

/** A thread as bb's events name it. */
export type ThreadRef = { id: string; originPluginId: string | null };

type HolderStore = Pick<Store, "roleOfThread" | "agent">;

/**
 * The agent whose thread `thread` is while it holds its issue, or null for any other thread. why
 * the plugin's id first: a thread another plugin made is skipped before SQLite is touched.
 */
export function holderOfThread(pluginId: string, store: HolderStore, thread: ThreadRef): (Agent & { threadId: string }) | null {
  if (thread.originPluginId !== pluginId) return null;
  const role = store.roleOfThread(thread.id);
  return role?.kind === "agent" ? holding(store, role.coordinatorId, role.agentId) : null;
}

/** The agent as stored now while it holds its issue and has a thread; else null. */
export function holding(store: Pick<Store, "agent">, coordinatorId: Agent["coordinatorId"], id: Agent["id"]): (Agent & { threadId: string }) | null {
  const agent = store.agent(coordinatorId, id);
  return agent !== null && agent.ended === null && agent.threadId !== null ? { ...agent, threadId: agent.threadId } : null;
}
