// A regional manager's record, as the panel changes it: created with its profile and no thread,
// started by the goal sent from its page (in a chat, on a provider with a desk: chat/lifecycle/chats.ts),
// its profile edited before and after, and deleted while it has no thread. Once it has a thread, its name is that thread's title, which bb keeps, and the store
// keeps the rest (profile.ts).
import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract } from "../../contract.ts";
import { isManagerLevel } from "../../model/chat/desks.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";
import type { Chats } from "../chat/lifecycle/chats.ts";
import { serialBy } from "./in-turn.ts";
import type { Store } from "../store/store.ts";

// The part of bb the record uses, as narrow as the code reads it: an edit renames, and reads nothing back.
type ManagerBb = { sdk: { threads: { update(args: Pick<Parameters<BbPluginApi["sdk"]["threads"]["update"]>[0], "threadId" | "title">): Promise<unknown> } } };

type Deps = {
  bb: ManagerBb;
  store: Pick<Store, "insertCoordinator" | "startOf" | "coordinator" | "setProfile" | "rename" | "removeCoordinator">;
  chats: Pick<Chats, "start" | "opened">;
  /** The list reads every record; a create, an edit or a delete makes it stale. A start's bind refreshes it (server.ts). */
  onChange(): void;
};

type ManagerMethods = Pick<typeof coordinatorContract, "createCoordinator" | "startCoordinator" | "setProfile" | "deleteCoordinator">;

export function managerHandlers({ bb, store, chats, onChange }: Deps): PluginRpcHandlers<ManagerMethods> {
  // why one operation per regional manager at a time: a double submit of its goal then finds it started and spawns no second thread or chat,
  // and two saves, from two tabs, never land half each, the title of one beside the description of the other.
  const inTurn = serialBy<CoordinatorId>();

  function startOf(id: CoordinatorId) {
    const start = store.startOf(id);
    if (start === null) throw new Refusal({ code: "not_found", message: `There is no regional manager ${id}.` });
    return start;
  }

  /** The started manager's threads, its chat first: one while it has no chat, or while one it started in has no work thread yet. */
  function threadsOf(id: CoordinatorId, opensIn: string): Set<string> {
    const coordinator = store.coordinator(id);
    return new Set(coordinator === null ? [opensIn] : [coordinator.threadId, coordinator.workThreadId]);
  }

  return {
    createCoordinator: ({ profile }) => {
      const coordinatorId = coordinatorIdSchema.parse(randomUUID());
      store.insertCoordinator({ id: coordinatorId, ticket: randomUUID(), ...profile, createdAt: Date.now() });
      onChange();
      return { coordinatorId };
    },

    // why refused below Medium: no manager runs on Low, and the composer gives a model that lists no High its closest level, which can be Low.
    // why a started one answers with the thread it opens in: a goal sent twice, or again after a start that stopped before its chat spawned, opens the chat.
    startCoordinator: ({ coordinatorId, request }) =>
      inTurn(coordinatorId, async () => {
        const start = startOf(coordinatorId);
        if (start.kind === "started") return { threadId: await chats.opened(coordinatorId) };
        if (!isManagerLevel(request.reasoningLevel)) throw new Refusal({ code: "invalid", message: belowMedium(request.reasoningLevel) });
        return { threadId: await chats.start(coordinatorId, start, request) };
      }),

    // why the titles first: a refused rename then writes nothing of the profile. why both threads: the chat is the one the user sees, and the work thread opens beside it.
    // why the name kept too: a manager started in a chat spawns its work thread titled with it later.
    setProfile: ({ coordinatorId, profile: { name, ...kept } }) =>
      inTurn(coordinatorId, async () => {
        const start = startOf(coordinatorId);
        if (start.kind === "started") for (const threadId of threadsOf(coordinatorId, start.threadId)) await bb.sdk.threads.update({ threadId, title: name });
        store.rename(coordinatorId, name);
        store.setProfile(coordinatorId, kept);
        onChange();
        return {};
      }),

    deleteCoordinator: ({ coordinatorId }) =>
      inTurn(coordinatorId, async () => {
        if (startOf(coordinatorId).kind === "started") throw new Refusal({ code: "conflict", message: "This regional manager has a thread: archive or delete it in bb to remove it." });
        store.removeCoordinator(coordinatorId);
        onChange();
        return {};
      }),
  };
}

/** Why a manager can't start on `level`, and the way forward. */
const belowMedium = (level: string): string =>
  `A regional manager runs on Medium reasoning or higher, and this one would start on ${level}. Pick a model that supports Medium or higher, and set its reasoning to Medium or more.`;
