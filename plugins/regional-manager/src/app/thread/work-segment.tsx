// A manager's chat names its work thread in the context row above its composer: Work thread, which
// opens the thread the manager actually runs in, hidden from the sidebar, in a split on the right.
// Shown only in a chat: a manager with no chat has one thread, already open.
import { experimental_THREAD_CONTEXT_SEGMENT_GROUPS as GROUPS, useBbNavigate, type ExperimentalThreadContextSegmentProps } from "@get-bb/plugin-sdk/app";
import { useWorkThreadOf } from "./work-thread.ts";

export const workSegment = {
  id: "work",
  title: "Work thread",
  group: GROUPS.thread,
  summary: WorkButton,
  useVisible: ({ threadId }: { threadId: string }) => useWorkThreadOf(threadId) !== null,
};

function WorkButton({ threadId }: ExperimentalThreadContextSegmentProps) {
  const navigate = useBbNavigate();
  const workThreadId = useWorkThreadOf(threadId);
  return workThreadId === null ? null : (
    <button
      type="button"
      aria-label="Open the manager's work thread beside the chat"
      onClick={() => navigate.toThread(workThreadId, { split: true })}
      className="flex cursor-pointer items-center rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      Work thread
    </button>
  );
}
