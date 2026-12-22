import { experimental_useAppPanel, useBbContext, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useSyncExternalStore } from "react";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { issueTabOf } from "../board/issue-tab/open-issue.ts";
import { useBoardIssue } from "../board/use-board-issue.ts";
import { useCoordinatorOfThread } from "../profile/use-manager.ts";

export const paneMarker = { id: "pane", component: PaneMarker };

export function openIssueTabIn(threadId: string, issueId: IssueId): void {
  requested.set(threadId, issueId);
  notify();
}

export function threadOfPane(element: Element): string | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const markers = at.querySelectorAll<HTMLElement>(`[${PANE_ATTRIBUTE}]`);
    if (markers.length > 0) return markers.length === 1 ? (markers[0]?.getAttribute(PANE_ATTRIBUTE) ?? null) : null;
  }
  return null;
}

function PaneMarker({ threadId }: ExperimentalThreadHeaderRowProps) {
  useShown(threadId);
  const issueId = useSyncExternalStore(subscribe, () => requested.get(threadId) ?? null);
  return (
    <span hidden data-rmi-pane={threadId}>
      {issueId !== null && <TabOpener threadId={threadId} issueId={issueId} />}
    </span>
  );
}

const PANE_ATTRIBUTE = "data-rmi-pane";

const requested = new Map<string, IssueId>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const shown = new Map<string, number>();

function useShown(threadId: string): void {
  useEffect(() => {
    shown.set(threadId, (shown.get(threadId) ?? 0) + 1);
    return () => {
      const left = (shown.get(threadId) ?? 1) - 1;
      if (left > 0) return void shown.set(threadId, left);
      shown.delete(threadId);
      queueMicrotask(() => {
        if (!shown.has(threadId) && requested.delete(threadId)) notify();
      });
    };
  }, [threadId]);
}

function TabOpener({ threadId, issueId }: { threadId: string; issueId: IssueId }) {
  const { coordinator } = useCoordinatorOfThread(threadId);
  return coordinator === null ? null : <BoardTabOpener threadId={threadId} coordinatorId={coordinator.id} issueId={issueId} />;
}

function BoardTabOpener({ threadId, coordinatorId, issueId }: { threadId: string; coordinatorId: CoordinatorId; issueId: IssueId }) {
  const panel = experimental_useAppPanel();
  const focused = useBbContext().threadId;
  const title = useBoardIssue(coordinatorId, issueId).issue?.title ?? null;
  useEffect(() => {
    if (!panel.openTab(issueTabOf(issueId, title))) return;
    if (requested.get(threadId) !== issueId) return;
    requested.delete(threadId);
    notify();
  }, [title, issueId, panel, threadId, focused]);
  return null;
}
