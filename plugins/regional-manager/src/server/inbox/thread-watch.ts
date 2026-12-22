import type { Agent } from "../../model/agent/agent.ts";
import { holderOfThread, type ThreadRef } from "../agents/events/holder.ts";
import { questionOf, type InteractionPayload } from "../../model/interaction.ts";
import type { Store } from "../store/store.ts";
import type { Inbox } from "./inbox.ts";

type Interaction = { payload: InteractionPayload };

type WatchBb = {
  pluginId: string;
  events: {
    on(event: "thread.failed", handler: (payload: { thread: ThreadRef; error: string | null }) => void): void;
    on(event: "interaction.pending", handler: (payload: { thread: ThreadRef; interaction: Interaction }) => void): void;
  };
};

type Deps = { bb: WatchBb; store: Pick<Store, "roleOfThread" | "agent">; inbox: Pick<Inbox, "record"> };

export function watchAgentThreads({ bb, store, inbox }: Deps): void {
  const on = (agent: Agent) => ({ issueId: agent.issueId, agentId: agent.id });

  bb.events.on("thread.failed", ({ thread, error }) => {
    const agent = holderOfThread(bb.pluginId, store, thread);
    if (agent !== null) inbox.record(agent.coordinatorId, { kind: "failed", ...on(agent), error });
  });

  bb.events.on("interaction.pending", ({ thread, interaction }) => {
    const agent = holderOfThread(bb.pluginId, store, thread);
    if (agent !== null) inbox.record(agent.coordinatorId, { kind: "needs-input", ...on(agent), question: questionOf(interaction.payload) });
  });
}
