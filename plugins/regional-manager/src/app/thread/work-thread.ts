import type { BbNavigate } from "@get-bb/plugin-sdk/app";
import { useCoordinatorOfThread } from "../profile/use-manager.ts";

export function useWorkThreadOf(threadId: string): string | null {
  const { coordinator } = useCoordinatorOfThread(threadId);
  return coordinator === null || coordinator.workThreadId === threadId ? null : coordinator.workThreadId;
}

export type WorkTarget = { workThreadId: string; messageSeq: number | null };

export const openWork = (navigate: BbNavigate, { workThreadId, messageSeq }: WorkTarget): void =>
  navigate.toThread(workThreadId, messageSeq === null ? { split: true } : { split: true, messageSeq });
