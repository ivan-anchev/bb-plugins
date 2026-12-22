import type { PluginSidebarThreadsState } from "@get-bb/plugin-sdk/app";
import type { ListedCoordinator as Coordinator, NotStarted } from "../../contract.ts";

type CoordinatorGroup<Project, Thread> = { project: Project; rows: { coordinator: Coordinator; thread: Thread }[] };

type ListView<Project, Thread> =
  | { kind: "loading" }
  | { kind: "listed"; notStarted: readonly NotStarted[]; groups: CoordinatorGroup<Project, Thread>[] }
  | { kind: "empty" }
  | { kind: "failed" };

type Read = { data: { coordinators: readonly Coordinator[]; notStarted: readonly NotStarted[] } | undefined; error: Error | null; isLoading: boolean };

export function listView<Project extends { id: string }, Thread extends { id: string; projectId: string }>(
  read: Read,
  live: Pick<PluginSidebarThreadsState, "status"> & { threads: readonly Thread[]; projects: readonly Project[] },
): ListView<Project, Thread> {
  if (read.isLoading) return { kind: "loading" };
  const notStarted = read.data?.notStarted ?? [];
  const groups = groupByProject(read.data?.coordinators ?? [], live.threads, live.projects);
  if (notStarted.length > 0 || groups.length > 0) return { kind: "listed", notStarted, groups };
  if (live.status === "loading") return { kind: "loading" };
  return read.error === null && live.status === "ready" ? { kind: "empty" } : { kind: "failed" };
}

function groupByProject<Project extends { id: string }, Thread extends { id: string; projectId: string }>(
  coordinators: readonly Coordinator[],
  threads: readonly Thread[],
  projects: readonly Project[],
): CoordinatorGroup<Project, Thread>[] {
  const groups = new Map<string, CoordinatorGroup<Project, Thread>>();
  for (const coordinator of coordinators) {
    const thread = threads.find((t) => t.id === coordinator.threadId);
    const project = projects.find((p) => p.id === thread?.projectId);
    if (thread === undefined || project === undefined) continue;
    const group = groups.get(project.id) ?? { project, rows: [] };
    group.rows.push({ coordinator, thread });
    groups.set(project.id, group);
  }
  return [...groups.values()];
}
