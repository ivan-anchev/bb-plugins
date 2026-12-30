import { experimental_useAppPanel, useBbNavigate, useSdk, type PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { IssueRow } from "../../contract.ts";
import { issueIdSchema, type IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { prFilesUrl } from "../../model/verdict/pr.ts";

export const CHANGES_TAB = { id: "changes", context: { kind: "thread" }, availability: "action" } as const;

export const changesTabParamsSchema = z.object({ issueId: issueIdSchema });
type ChangesTabParams = z.infer<typeof changesTabParamsSchema>;

type FileTarget = { path: string; sequence: number };

export function useOpenChanges(coordinatorId: CoordinatorId, issue: IssueRow): (path?: string) => void {
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const openTab = (path: string | undefined) => {
    const params: ChangesTabParams = { issueId: issue.id };
    panel.openTab({ tab: CHANGES_TAB, params, title: `${issue.id} changes` });
    if (path !== undefined) fileTargets.show(targetKey(coordinatorId, issue.id), path);
  };
  return (path) => {
    const { pr } = issue;
    if (pr === null) return openTab(path);
    void environmentGone(sdk, issue.agent?.environmentId ?? null).then((gone) => (gone ? navigate.openUrl(prFilesUrl(pr)) : openTab(path)));
  };
}

async function environmentGone(sdk: PluginBrowserBbSdk, environmentId: string | null): Promise<boolean> {
  if (environmentId === null) return true;
  const environment = await sdk.environments.get({ environmentId }).catch(() => null);
  return environment?.status === "destroyed";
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
