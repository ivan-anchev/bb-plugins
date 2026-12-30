import { experimental_useAppPanel, experimental_usePanelTabs, useBbContext, type ExperimentalPanelTab, type ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useState, useSyncExternalStore } from "react";
import { GIT_PLUGIN } from "../../model/changes/git-plugin.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { issueTabOf } from "../board/issue-tab/open-issue.ts";
import { useBoardIssue } from "../board/use-board-issue.ts";
import { useCoordinatorOfThread } from "../profile/use-manager.ts";

export const paneMarker = { id: "pane", component: PaneMarker };

export function openIssueTabIn(threadId: string, issueId: IssueId): void {
  request(threadId, { kind: "issue", issueId });
}

export function openDiffIn(threadId: string): void {
  request(threadId, { kind: "diff" });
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
  const asked = useSyncExternalStore(subscribe, () => requested.get(threadId) ?? null);
  return (
    <span hidden data-rmi-pane={threadId}>
      {asked !== null && <RequestOpener threadId={threadId} asked={asked} />}
    </span>
  );
}

function RequestOpener({ threadId, asked }: { threadId: string; asked: PaneRequest }) {
  switch (asked.kind) {
    case "issue":
      return <TabOpener threadId={threadId} issueId={asked.issueId} />;
    case "diff":
      return <DiffTabOpener threadId={threadId} asked={asked} />;
    default:
      return asked satisfies never;
  }
}

const PANE_ATTRIBUTE = "data-rmi-pane";

type PaneRequest = { kind: "issue"; issueId: IssueId } | { kind: "diff" };

const requested = new Map<string, PaneRequest>();
const listeners = new Set<() => void>();

function request(threadId: string, asked: PaneRequest): void {
  requested.set(threadId, asked);
  notify();
}

function settle(threadId: string, asked: PaneRequest): void {
  if (requested.get(threadId) !== asked) return;
  requested.delete(threadId);
  notify();
}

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
    const asked = requested.get(threadId);
    if (asked?.kind !== "issue" || asked.issueId !== issueId || !panel.openTab(issueTabOf(issueId, title))) return;
    settle(threadId, asked);
  }, [title, issueId, panel, threadId, focused]);
  return null;
}

const DIFF_RETRY_MS = 150;
const DIFF_ATTEMPTS = 20;

function DiffTabOpener({ threadId, asked }: { threadId: string; asked: PaneRequest }) {
  const panel = experimental_useAppPanel();
  const { open, selectedKey, tabs } = experimental_usePanelTabs();
  const [attempt, setAttempt] = useState(0);
  const diff = tabs.find(isGitDiff)?.key ?? null;
  useEffect(() => {
    if ((diff !== null && open && selectedKey === diff) || attempt >= DIFF_ATTEMPTS) return settle(threadId, asked);
    if (diff !== null) panel.selectTab(diff);
    const retry = setTimeout(() => setAttempt(attempt + 1), DIFF_RETRY_MS);
    return () => clearTimeout(retry);
  }, [attempt, diff, open, selectedKey, panel, threadId, asked]);
  return null;
}

const isGitDiff = ({ detail }: ExperimentalPanelTab): boolean => detail.kind === "plugin" && detail.pluginId === GIT_PLUGIN;
