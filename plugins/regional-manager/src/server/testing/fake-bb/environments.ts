import { z } from "zod";
import type { EnvironmentProvider } from "../../../model/agent/agent.ts";
import { attachmentCopier } from "../../attachments/copy-in.ts";
import { attachmentHandlers } from "../../attachments/open-attachment.ts";
import { bbHttpError } from "../helpers.ts";
import type { SpawnArgs } from "../fake-threads.ts";

export const LOCAL_HOST = "host_local";

const ENVIRONMENT_PROVIDERS: EnvironmentProvider[] = [
  { id: "project-checkout", inputs: { type: "object" }, acceptsEmptyInputs: true, machineProviderId: null },
  { id: "personal-workspace", inputs: null, acceptsEmptyInputs: true, machineProviderId: null },
  { id: "boat-sandbox", inputs: { type: "object" }, acceptsEmptyInputs: true, environmentProviderId: "project-checkout", machineProviderId: "boat-sandbox", machineInputs: { type: "object" }, machineAcceptsEmptyInputs: true },
];

export const HEAD = "0123456789abcdef0123456789abcdef01234567";

export const PROJECT_NAME = "Webhooks";

export type FakeEnvironments = ReturnType<typeof fakeEnvironments>;

export function fakeEnvironments() {
  const project: { remote: string | null; failure: Error | null } = { remote: "https://github.com/acme/webhooks.git", failure: null };
  const git: {
    checkouts: Map<string, string>;
    heads: Map<string, string>;
    changedFiles: Map<string, number>;
    allChanges: Map<string, { insertions: number; deletions: number; fileCount: number }>;
    nonGit: Set<string>;
    offline: Set<string>;
    newer: Map<string, object>;
    calls: string[][];
    holding: boolean;
    held: (() => void)[];
  } = {
    checkouts: new Map(),
    heads: new Map(),
    changedFiles: new Map(),
    allChanges: new Map(),
    nonGit: new Set(),
    offline: new Set(),
    newer: new Map(),
    calls: [],
    holding: false,
    held: [],
  };
  const repo: { local: Map<string, string>; origin: Map<string, string> } = { local: new Map([["main", HEAD]]), origin: new Map([["main", HEAD]]) };
  const provisioning: { holding: boolean; held: (() => void)[] } = { holding: false, held: [] };
  const kinds: { worktrees: Set<string>; sandboxes: Set<string> } = { worktrees: new Set(), sandboxes: new Set() };
  const projects = {
    async get(_: { projectId: string }) {
      if (project.failure !== null) throw project.failure;
      return { name: PROJECT_NAME, gitRemoteUrl: project.remote };
    },
  };
  const environmentRecords: { destroyed: Set<string>; defaultBranch: string | null; holding: boolean; held: (() => void)[] } = { destroyed: new Set(), defaultBranch: "main", holding: false, held: [] };
  const environments = {
    listProviders: async () => ENVIRONMENT_PROVIDERS,
    async get({ environmentId }: { environmentId: string }) {
      const answer = { status: environmentRecords.destroyed.has(environmentId) ? "destroyed" : "ready", defaultBranch: environmentRecords.defaultBranch, hostId: LOCAL_HOST, path: `/work/${environmentId}` };
      if (environmentRecords.holding) await new Promise<void>((release) => environmentRecords.held.push(release));
      return answer;
    },
  };
  function gitStatus(environmentId: string): object {
    const newer = git.newer.get(environmentId);
    if (newer !== undefined) return newer;
    if (git.nonGit.has(environmentId)) return { outcome: "not_applicable", reason: "non_git_environment", message: "The environment is not a git repository" };
    if (git.offline.has(environmentId)) return { outcome: "unavailable", failure: { code: "unknown", workspacePath: "/work/webhooks", message: "The environment's machine is offline" } };
    const branchName = git.checkouts.get(environmentId);
    const headSha = git.heads.get(environmentId) ?? HEAD;
    const fileCount = git.changedFiles.get(environmentId) ?? 0;
    return {
      outcome: "available",
      workspace: {
        checkout: branchName === undefined ? { kind: "detached", headSha } : { kind: "branch", branchName, headSha },
        workingTree: { fileCount, files: Array.from({ length: fileCount }, (_, i) => ({ path: `scratch-${i + 1}.txt`, status: "??", insertions: null, deletions: null })) },
        allChanges: { lineStatsComplete: true, ...(git.allChanges.get(environmentId) ?? { insertions: 0, deletions: 0, fileCount }) },
      },
    };
  }
  const plugins = {
    async callRpc<T>({ pluginId, method, input, outputSchema }: { pluginId?: string; method: string; input?: unknown; outputSchema: z.ZodType<T> }): Promise<T> {
      if (pluginId !== "bb--git" || method !== "status") throw new Error(`No rpc ${pluginId} ${method}`);
      const { keys } = z.object({ keys: z.array(z.string()) }).parse(input);
      git.calls.push(keys);
      const answer = outputSchema.parse(Object.fromEntries(keys.map((key) => [key, gitStatus(key)])));
      if (git.holding) await new Promise<void>((release) => git.held.push(release));
      return answer;
    },
  };
  const hostFiles = new Map<string, Buffer>();
  const files = {
    async read({ hostId, rootPath, path }: { hostId?: string; rootPath?: string; path: string }) {
      const bytes = hostFiles.get(`${hostId}:${path}`);
      if (rootPath === undefined || !path.startsWith(`${rootPath}/`)) throw bbHttpError(400, "path_outside_root", "Path is outside the root");
      if (bytes === undefined) throw bbHttpError(404, "file_not_found", `No such file: ${path}`);
      return { content: bytes.toString("base64"), contentEncoding: "base64" as const };
    },
    async write({ hostId, rootPath, path, content, contentEncoding }: { hostId?: string; rootPath?: string; path: string; content: string; contentEncoding?: "base64" | "utf8" }) {
      if (rootPath === undefined || !path.startsWith(`${rootPath}/`)) throw bbHttpError(400, "path_outside_root", "Path is outside the root");
      hostFiles.set(`${hostId}:${path}`, Buffer.from(content, contentEncoding ?? "utf8"));
      return {};
    },
  } satisfies Parameters<typeof attachmentCopier>[0]["sdk"]["files"] & Parameters<typeof attachmentHandlers>[0]["sdk"]["files"];

  function cutFrom(environment: SpawnArgs["environment"]): { tip: string } | { error: string } {
    const named = (name: string, tip: string | undefined) => (tip === undefined ? { error: `git worktree add failed: fatal: invalid reference: ${name}` } : { tip });
    const onOrigin = (name: string) => repo.origin.get(name.replace(/^origin\//, ""));
    if (environment?.type === "host" && environment.workspace?.type === "managed-worktree" && environment.workspace.baseBranch?.kind === "named") {
      const { name } = environment.workspace.baseBranch;
      return named(name, name.startsWith("origin/") ? onOrigin(name) : repo.local.get(name));
    }
    if (environment?.type === "host" && environment.workspace?.type === "managed-worktree") {
      const branch = environmentRecords.defaultBranch ?? "main";
      return named(`origin/${branch}`, onOrigin(branch));
    }
    const inputs: unknown = environment?.type === "provider" ? environment.inputs : null;
    const base = z.object({ branch: z.object({ baseBranch: z.string() }) }).safeParse(inputs);
    return base.success ? named(base.data.branch.baseBranch, onOrigin(base.data.branch.baseBranch)) : { tip: HEAD };
  }

  function provision(threadId: string, environment: SpawnArgs["environment"]): { environmentId: string; environmentBranchName: string } | { error: string } {
    const cut = cutFrom(environment);
    if ("error" in cut) return cut;
    const environmentId = `env_${threadId}`;
    git.heads.set(environmentId, cut.tip);
    git.checkouts.set(environmentId, `bb/${threadId}`);
    if (environment?.type === "host") {
      kinds.worktrees.add(environmentId);
      repo.local.set(`bb/${threadId}`, cut.tip);
    } else kinds.sandboxes.add(environmentId);
    return { environmentId, environmentBranchName: `bb/${threadId}` };
  }

  return {
    project,
    git,
    repo,
    provisioning,
    records: environmentRecords,
    hostFiles,
    sdk: { projects, environments, plugins, files },
    provision,
    lastThreadArchived(environmentId: string): void {
      if (kinds.sandboxes.has(environmentId)) environmentRecords.destroyed.add(environmentId);
    },
    commit(environmentId: string, sha: string): void {
      const branch = git.checkouts.get(environmentId);
      git.heads.set(environmentId, sha);
      if (kinds.worktrees.has(environmentId) && branch !== undefined) repo.local.set(branch, sha);
    },
    push(environmentId: string): string | null {
      const branch = git.checkouts.get(environmentId);
      if (branch === undefined) return null;
      repo.origin.set(branch, git.heads.get(environmentId) ?? HEAD);
      return branch;
    },
  };
}
