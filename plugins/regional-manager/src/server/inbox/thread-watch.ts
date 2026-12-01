// bb's thread events about agents, turned into inbox events. They stand in for the report to the
// parent that agents spawn without: a failure, a question for the user. A turn that ended is judged
// by turn-end.ts. Each handler skips threads another plugin made before it touches SQLite.
import type { Agent } from "../../model/agent/agent.ts";
import { questionOf, type InteractionPayload } from "../../model/interaction.ts";
import type { Store } from "../store/store.ts";
import type { Inbox } from "./inbox.ts";

type ThreadRef = { id: string; originPluginId: string | null };
type Interaction = { payload: InteractionPayload };

/** The parts of bb the watch uses, down to the fields it reads. */
type WatchBb = {
  pluginId: string;
  events: {
    on(event: "thread.failed", handler: (payload: { thread: ThreadRef; error: string | null }) => void): void;
    on(event: "interaction.pending", handler: (payload: { thread: ThreadRef; interaction: Interaction }) => void): void;
  };
};

type Deps = { bb: WatchBb; store: Pick<Store, "roleOfThread" | "agent">; inbox: Pick<Inbox, "record"> };

export function watchAgentThreads({ bb, store, inbox }: Deps): void {
  /** The agent whose thread this is while it holds its issue, or null for any other thread. */
  function holderOf(thread: ThreadRef): (Agent & { threadId: string }) | null {
    if (thread.originPluginId !== bb.pluginId) return null;
    const role = store.roleOfThread(thread.id);
    if (role?.kind !== "agent") return null;
    const agent = store.agent(role.coordinatorId, role.agentId);
    return agent !== null && agent.ended === null && agent.threadId !== null ? { ...agent, threadId: agent.threadId } : null;
  }

  const on = (agent: Agent) => ({ issueId: agent.issueId, agentId: agent.id });

  bb.events.on("thread.failed", ({ thread, error }) => {
    const agent = holderOf(thread);
    if (agent !== null) inbox.record(agent.coordinatorId, { kind: "failed", ...on(agent), error });
  });

  bb.events.on("interaction.pending", ({ thread, interaction }) => {
    const agent = holderOf(thread);
    // why tell the regional manager: only the user can answer an agent's question or approval, and it says so in its reply.
    if (agent !== null) inbox.record(agent.coordinatorId, { kind: "needs-input", ...on(agent), question: questionOf(interaction.payload) });
  });
}
