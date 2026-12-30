import { experimental_useAppPanel, useBbNavigate, useSdk, type PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { IssueRow } from "../../contract.ts";
import { issueIdSchema, type IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { prFilesUrl } from "../../model/verdict/pr.ts";
import { openDiffIn } from "../chat-links/panes.tsx";

export const CHANGES_TAB = { id: "changes", context: { kind: "thread" }, availability: "action" } as const;

export const changesTabParamsSchema = z.object({ issueId: issueIdSchema });
type ChangesTabParams = z.infer<typeof changesTabParamsSchema>;

type FileTarget = { path: string; sequence: number };

export function useOpenChanges(issue: IssueRow): () => void {
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const openTab = () => {
    const params: ChangesTabParams = { issueId: issue.id };
    panel.openTab({ tab: CHANGES_TAB, params, title: `${issue.id} changes` });
  };
  return () => {
    const { agent, pr } = issue;
    void threadWithDiff(sdk, agent).then((threadId) => {
      if (threadId !== null) {
        openDiffIn(threadId);
        navigate.toThread(threadId);
      } else if (pr !== null) navigate.openUrl(prFilesUrl(pr));
      else openTab();
    });
  };
}

async function threadWithDiff(sdk: PluginBrowserBbSdk, agent: IssueRow["agent"]): Promise<string | null> {
  const threadId = agent?.threadId ?? null;
  const environmentId = agent?.environmentId ?? null;
  if (threadId === null || environmentId === null) return null;
  const environment = await sdk.environments.get({ environmentId }).catch(() => null);
  return environment === null || environment.status === "destroyed" ? null : threadId;
}

export function useShowFile(coordinatorId: CoordinatorId, issueId: IssueId): (path: string) => void {
  return (path) => fileTargets.show(targetKey(coordinatorId, issueId), path);
}

export function useFileTarget(coordinatorId: CoordinatorId, issueId: IssueId): FileTarget | null {
  const key = targetKey(coordinatorId, issueId);
  return useSyncExternalStore(fileTargets.subscribe, () => fileTargets.get(key));
}

const targetKey = (coordinatorId: CoordinatorId, issueId: IssueId): string => `${coordinatorId}/${issueId}`;

const fileTargets = (() => {
  const targets = new Map<string, FileTarget>();
  const listeners = new Set<() => void>();
  let sequence = 0;
  return {
    get: (key: string): FileTarget | null => targets.get(key) ?? null,
    show(key: string, path: string): void {
      sequence += 1;
      targets.set(key, { path, sequence });
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
})();
