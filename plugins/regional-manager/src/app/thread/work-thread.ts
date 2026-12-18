// The work thread behind a manager's chat, for what opens it from the chat: the Work thread button
// above the composer (work-segment.tsx) and Show in work thread on a message (show-in-work.ts).
import type { BbNavigate } from "@get-bb/plugin-sdk/app";
import { useCoordinatorOfThread } from "../profile/use-manager.ts";

/**
 * The work thread of the manager whose chat this thread is; null for any other thread, and for a chat
 * whose first message hasn't started its work thread yet. why this test: a manager's threadId is its
 * chat, and differs from its workThreadId exactly when it has one.
 */
export function useWorkThreadOf(threadId: string): string | null {
  const { coordinator } = useCoordinatorOfThread(threadId);
  return coordinator === null || coordinator.workThreadId === threadId ? null : coordinator.workThreadId;
}

/** Where a press opens the work thread: a split on the right, at the work thread's message `messageSeq` (null: unanchored, at its end). */
export type WorkTarget = { workThreadId: string; messageSeq: number | null };

/** Opens the work thread at `target` in a split on the right. */
export const openWork = (navigate: BbNavigate, { workThreadId, messageSeq }: WorkTarget): void =>
  navigate.toThread(workThreadId, messageSeq === null ? { split: true } : { split: true, messageSeq });
