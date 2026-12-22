import { experimental_useRpcQuery, experimental_useSidebarThreads as useSidebarThreads, type PluginRpcResult, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { coordinatorContract as contract } from "../../contract.ts";
import type { Avatar } from "../../model/profile/avatar.ts";
import type { Profile } from "../../model/profile/profile.ts";
import type { CoordinatorId } from "../../model/role.ts";

type Coordinators = PluginRpcResult<(typeof contract)["coordinators"]>;

type Manager = { kind: "started"; threadId: string; inChat: boolean; working: boolean; profile: Profile | null } | { kind: "not-started"; profile: Profile };

export const useManager = (coordinatorId: CoordinatorId | null): Manager | null => useManagerRead(coordinatorId).manager;

export const useManagerName = (coordinatorId: CoordinatorId): string => useManager(coordinatorId)?.profile?.name ?? "the regional manager";

export function useManagerRead(coordinatorId: CoordinatorId | null) {
  const read = experimental_useRpcQuery({ contract, method: "coordinators", input: {} });
  const { threads } = useSidebarThreads();
  return { read, manager: managerOf(read.data, threads, coordinatorId) };
}

export function useTakenLooks(): { looks: Avatar[] | null; lastRead: Avatar[] | null; error: Error | null; retry(): void } {
  const read = experimental_useRpcQuery({ contract, method: "coordinators", input: {} });
  const lastRead = read.data === undefined ? null : [...read.data.coordinators, ...read.data.notStarted].map(({ avatar }) => avatar);
  return { looks: read.error === null ? lastRead : null, lastRead, error: read.error, retry: () => void read.refetch() };
}

export function useCoordinatorOfThread(threadId: string) {
  const read = experimental_useRpcQuery({ contract, method: "coordinators", input: {} });
  return { read, coordinator: read.data?.coordinators.find((coordinator) => coordinator.threadId === threadId) ?? null };
}

export const useIsManagerThread = ({ threadId }: { threadId: string }): boolean => useCoordinatorOfThread(threadId).coordinator !== null;

function managerOf(list: Coordinators | undefined, threads: readonly PluginSidebarThread[], coordinatorId: CoordinatorId | null): Manager | null {
  const waiting = list?.notStarted.find(({ id }) => id === coordinatorId);
  if (waiting !== undefined) return { kind: "not-started", profile: { name: waiting.name, description: waiting.description, avatar: waiting.avatar } };
  const started = list?.coordinators.find(({ id }) => id === coordinatorId);
  if (started === undefined) return null;
  const thread = threads.find(({ id }) => id === started.threadId);
  return { kind: "started", threadId: started.threadId, inChat: started.threadId !== started.workThreadId, working: started.workThreadId !== null, profile: thread === undefined ? null : { name: thread.displayTitle, description: started.description, avatar: started.avatar } };
}
