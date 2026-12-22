import type { Agent } from "../../model/agent/agent.ts";
import type { HandoffCheck } from "../../model/verdict/check.ts";
import type { Store } from "../store/store.ts";

export function handingAgent(store: Pick<Store, "agent">, { coordinatorId, subject }: Pick<HandoffCheck, "coordinatorId" | "subject">): Agent & { threadId: string } {
  const agent = store.agent(coordinatorId, subject.agentId);
  if (agent === null || agent.threadId === null) throw new Error(`The agent ${subject.agentId} of ${coordinatorId} has no thread.`);
  return { ...agent, threadId: agent.threadId };
}
