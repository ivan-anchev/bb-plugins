// Turning a started manager's chat on: the chat ticket recorded with its update for the manager,
// then bb brought to match it, the chat spawned first and the work thread hidden behind it. Derived
// from what the store and bb hold each time, so a call that failed halfway is finished by the next.
// Archive, delete, agents' parent and Off are front-desk 04's.
import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { Coordinator, coordinatorContract } from "../../contract.ts";
import type { Execution } from "../../model/agent/execution.ts";
import { backingOf, deskIdOf, type ChatProvider } from "../../model/chat/desks.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { threadExecution, type ThreadExecutionBb } from "../execution/thread-execution.ts";
import type { Inbox } from "../inbox/inbox.ts";
import { serialBy } from "../manager/in-turn.ts";
import type { Spawner } from "../spawn.ts";
import type { Store } from "../store/store.ts";

type Thread = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["get"]>>;

/** The parts of bb turning a chat on uses, down to the fields it reads. */
type ChatsBb = ThreadExecutionBb & {
  sdk: {
    threads: {
      get(args: { threadId: string }): Promise<Pick<Thread, "title" | "visibility">>;
      update(args: { threadId: string; visibility: "hidden" }): Promise<unknown>;
    };
  };
};

type Deps = {
  bb: ChatsBb;
  store: Pick<Store, "coordinator" | "ensureChatTicket">;
  spawner: Pick<Spawner, "chat">;
  /** Wakes the manager for the chat-switched update its ticket was recorded with. */
  inbox: Pick<Inbox, "recorded">;
  /** The managers' list changed: a manager's thread the user opens is its chat now. */
  onChange(): void;
  now(): number;
};

export function chatHandlers({ bb, store, spawner, inbox, onChange, now }: Deps): PluginRpcHandlers<Pick<typeof coordinatorContract, "setChat">> {
  const inTurn = serialBy<CoordinatorId>();

  /** The started manager; refused when there is none. */
  function startedManager(id: CoordinatorId): Coordinator {
    const coordinator = store.coordinator(id);
    if (coordinator === null) throw new Refusal({ code: "not_found", message: `There is no started regional manager ${id}.` });
    return coordinator;
  }

  /** What the manager's work thread runs on, and the provider its chat runs in front of; refused for a provider with no desk. */
  async function backedExecution({ workThreadId }: Coordinator): Promise<{ execution: Execution; backing: ChatProvider }> {
    const execution = await threadExecution(bb, workThreadId);
    if (execution === null) throw new Refusal({ code: "conflict", message: "The manager's thread has no turn on record yet. Try again once its first turn has started." });
    const backing = backingOf(execution.providerId);
    if (backing === null) throw new Refusal({ code: "conflict", message: `A manager on ${execution.providerId} can't have a chat yet: chats run in front of Claude Code and Codex managers.` });
    return { execution, backing };
  }

  /** Spawns the chat under its ticket, titled as the manager, on its work thread's model. */
  async function spawnChat(coordinator: Coordinator, ticket: string, backing: ChatProvider, { model, reasoningLevel }: Execution): Promise<string> {
    const { title } = await bb.sdk.threads.get({ threadId: coordinator.workThreadId });
    return spawner.chat(ticket, { coordinator, title: title ?? "Regional manager", deskId: deskIdOf(backing), model, reasoningLevel });
  }

  /** Hides the work thread behind its chat, unless bb shows it hidden already. */
  async function hideWork(workThreadId: string): Promise<void> {
    const { visibility } = await bb.sdk.threads.get({ threadId: workThreadId });
    if (visibility !== "hidden") await bb.sdk.threads.update({ threadId: workThreadId, visibility: "hidden" });
  }

  return {
    /** The Chat switch, on: the manager's chat, spawned once, in front of its work thread, hidden. Returns the chat. */
    setChat: ({ coordinatorId }) =>
      inTurn(coordinatorId, async () => {
        const coordinator = startedManager(coordinatorId);
        const { execution, backing } = await backedExecution(coordinator);
        const wanted = store.ensureChatTicket(coordinatorId, deskIdOf(backing), now());
        inbox.recorded(coordinatorId);
        // why the chat first: the user can always open one of the two; the work thread hides only once its chat exists.
        const threadId = wanted.threadId ?? (await spawnChat(coordinator, wanted.ticket, backing, execution));
        await hideWork(coordinator.workThreadId);
        onChange();
        return { threadId };
      }),
  };
}
