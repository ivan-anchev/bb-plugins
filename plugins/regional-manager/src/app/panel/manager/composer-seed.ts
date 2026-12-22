import type { NewThreadComposerProps, PluginSidebarProject, PluginSidebarThreadsState } from "@get-bb/plugin-sdk/app";

export type ComposerSeed = Pick<NewThreadComposerProps, "defaultProjectId" | "defaultEnvironment">;

export function composerSeed(
  projectInView: string | null,
  sidebar: Pick<PluginSidebarThreadsState, "status"> & { projects: readonly Pick<PluginSidebarProject, "id" | "isPersonal">[] },
  host: { hostId: string | null } | undefined,
): ComposerSeed | null {
  if (sidebar.status !== "ready" || host === undefined) return null;
  const { hostId } = host;
  return {
    defaultProjectId: projectInView ?? sidebar.projects.find((project) => !project.isPersonal)?.id,
    defaultEnvironment: hostId === null ? undefined : { type: "host", hostId, workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
  };
}
