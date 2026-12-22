import { randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract } from "../../contract.ts";
import { isManagerLevel } from "../../model/chat/desks.ts";
import { coordinatorIdSchema, type CoordinatorId } from "../../model/role.ts";
import type { Chats } from "../chat/lifecycle/chats.ts";
import { serialBy } from "./in-turn.ts";
import type { Store } from "../store/store.ts";

type ManagerBb = { sdk: { threads: { update(args: Pick<Parameters<BbPluginApi["sdk"]["threads"]["update"]>[0], "threadId" | "title">): Promise<unknown> } } };

type Deps = {
  bb: ManagerBb;
  store: Pick<Store, "insertCoordinator" | "startOf" | "coordinator" | "setProfile" | "rename" | "removeCoordinator">;
  chats: Pick<Chats, "start" | "opened">;
  onChange(): void;
};

type ManagerMethods = Pick<typeof coordinatorContract, "createCoordinator" | "startCoordinator" | "setProfile" | "deleteCoordinator">;

export function managerHandlers({ bb, store, chats, onChange }: Deps): PluginRpcHandlers<ManagerMethods> {
  const inTurn = serialBy<CoordinatorId>();

  function startOf(id: CoordinatorId) {
    const start = store.startOf(id);
    if (start === null) throw new Refusal({ code: "not_found", message: `There is no regional manager ${id}.` });
    return start;
  }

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

    startCoordinator: ({ coordinatorId, request }) =>
      inTurn(coordinatorId, async () => {
        const start = startOf(coordinatorId);
        if (start.kind === "started") return { threadId: await chats.opened(coordinatorId) };
        if (!isManagerLevel(request.reasoningLevel)) throw new Refusal({ code: "invalid", message: belowMedium(request.reasoningLevel) });
        return { threadId: await chats.start(coordinatorId, start, request) };
      }),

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

const belowMedium = (level: string): string =>
  `A regional manager runs on Medium reasoning or higher, and this one would start on ${level}. Pick a model that supports Medium or higher, and set its reasoning to Medium or more.`;
