// Tests only: where bb runs threads: its environments, worktrees and sandboxes, the branches it cuts
// for them from the project's repository, bb's git plugin reading each, the files on its hosts, and
// the project itself.
import { z } from "zod";
import type { EnvironmentProvider } from "../../../model/agent/agent.ts";
import { attachmentCopier } from "../../attachments/copy-in.ts";
import { attachmentHandlers } from "../../attachments/open-attachment.ts";
import { bbHttpError } from "../helpers.ts";
import type { SpawnArgs } from "../fake-threads.ts";

/** The machine bb runs on, where the fake keeps every environment and thread storage. */
export const LOCAL_HOST = "host_local";

// As bb lists them (schemas shortened): boat-sandbox composes project-checkout with a machine of its own.
const ENVIRONMENT_PROVIDERS: EnvironmentProvider[] = [
  { id: "project-checkout", inputs: { type: "object" }, acceptsEmptyInputs: true, machineProviderId: null },
  { id: "personal-workspace", inputs: null, acceptsEmptyInputs: true, machineProviderId: null },
  { id: "boat-sandbox", inputs: { type: "object" }, acceptsEmptyInputs: true, environmentProviderId: "project-checkout", machineProviderId: "boat-sandbox", machineInputs: { type: "object" }, machineAcceptsEmptyInputs: true },
];

/** The commit bb's git plugin reads checked out in every environment a test doesn't set another for: the one its done handoffs claim. */
export const HEAD = "0123456789abcdef0123456789abcdef01234567";

/** The project every regional manager here works in: its issues are WEB-1, WEB-2… */
export const PROJECT_NAME = "Webhooks";

export type FakeEnvironments = ReturnType<typeof fakeEnvironments>;

export function fakeEnvironments() {
  /** The project as bb gives it: its git remote (null: none), or the error bb refuses to say it with instead (null: says it). A test may change it between ticks. */
  const project: { remote: string | null; failure: Error | null } = { remote: "https://github.com/acme/webhooks.git", failure: null };
  /**
   * bb's git plugin as the plugin reaches it, by environment id: the branch each has checked out
   * (absent: none, as when detached; bb checks out the branch it made a new environment on), the
   * commit (absent: HEAD), how many files changed in its
   * working tree (absent: none),
   * the ones outside git, the ones whose machine it can't read, and a row a newer bb--git answers
   * instead, in a shape the plugin's contract doesn't name; and the keys of every `status` call.
   * Set `holding` to keep each answer, as read when called, until the test calls its release in `held`.
   */
  const git: {
    checkouts: Map<string, string>;
    heads: Map<string, string>;
    changedFiles: Map<string, number>;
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
    nonGit: new Set(),
    offline: new Set(),
    newer: new Map(),
    calls: [],
    holding: false,
    held: [],
  };
  /**
   * The project's repository as bb cuts new branches from it: the branches of its checkout on the
   * regional manager's machine (`local`), which every worktree's branch is, kept after its worktree
   * is removed (bb-facts P1c), and origin's (`origin`), each with its tip. A sandbox's branch is in
   * neither: only a push puts it on origin (SH4). A test commits and pushes with commit and push.
   */
  const repo: { local: Map<string, string>; origin: Map<string, string> } = { local: new Map([["main", HEAD]]), origin: new Map([["main", HEAD]]) };
  /**
   * Set `holding` to have bb answer each spawn of a new environment before it provisions it, as bb
   * does, until the test calls its provisioning in `held`: the thread has no environment meanwhile,
   * and its branch is cut from its base as the repository has it then.
   */
  const provisioning: { holding: boolean; held: (() => void)[] } = { holding: false, held: [] };
  /** The environments bb made as a worktree, and as a sandbox, by id. */
  const kinds: { worktrees: Set<string>; sandboxes: Set<string> } = { worktrees: new Set(), sandboxes: new Set() };
  const projects = {
    async get(_: { projectId: string }) {
      if (project.failure !== null) throw project.failure;
      return { name: PROJECT_NAME, gitRemoteUrl: project.remote };
    },
  };
  /**
   * bb's environments: the ones it has destroyed, as when their sandbox was removed (every other one
   * is ready), and the project's default branch bb records on each. Set `holding` to keep each answer, as read when called, until the test calls its release in `held`.
   */
  const environmentRecords: { destroyed: Set<string>; defaultBranch: string | null; holding: boolean; held: (() => void)[] } = { destroyed: new Set(), defaultBranch: "main", holding: false, held: [] };
  const environments = {
    listProviders: async () => ENVIRONMENT_PROVIDERS,
    async get({ environmentId }: { environmentId: string }) {
      const answer = { status: environmentRecords.destroyed.has(environmentId) ? "destroyed" : "ready", defaultBranch: environmentRecords.defaultBranch, hostId: LOCAL_HOST, path: `/work/${environmentId}` };
      if (environmentRecords.holding) await new Promise<void>((release) => environmentRecords.held.push(release));
      return answer;
    },
  };
  // As bb--git answers `status`, each key's row in its shape; the caller's schema parses it, as bb's callRpc does.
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
      },
    };
  }
  const plugins = {
    // why any input: bb's SDK takes any JSON; git's status RPC takes the keys of the environments to read.
    async callRpc<T>({ pluginId, method, input, outputSchema }: { pluginId?: string; method: string; input?: unknown; outputSchema: z.ZodType<T> }): Promise<T> {
      if (pluginId !== "bb--git" || method !== "status") throw new Error(`No rpc ${pluginId} ${method}`);
      const { keys } = z.object({ keys: z.array(z.string()) }).parse(input);
      git.calls.push(keys);
      const answer = outputSchema.parse(Object.fromEntries(keys.map((key) => [key, gitStatus(key)])));
      if (git.holding) await new Promise<void>((release) => git.held.push(release));
      return answer;
    },
  };
  /** The files on bb's hosts, by host and absolute path; a test saves an agent's evidence here. */
  const hostFiles = new Map<string, Buffer>();
  const files = {
    // As bb does: a path outside its root, or no file there, is refused; a file comes back as base64.
    async read({ hostId, rootPath, path }: { hostId?: string; rootPath?: string; path: string }) {
      const bytes = hostFiles.get(`${hostId}:${path}`);
      if (rootPath === undefined || !path.startsWith(`${rootPath}/`)) throw bbHttpError(400, "path_outside_root", "Path is outside the root");
      if (bytes === undefined) throw bbHttpError(404, "file_not_found", `No such file: ${path}`);
      return { content: bytes.toString("base64"), contentEncoding: "base64" as const };
    },
    // As bb does: a path outside its root is refused.
    async write({ hostId, rootPath, path, content, contentEncoding }: { hostId?: string; rootPath?: string; path: string; content: string; contentEncoding?: "base64" | "utf8" }) {
      if (rootPath === undefined || !path.startsWith(`${rootPath}/`)) throw bbHttpError(400, "path_outside_root", "Path is outside the root");
      hostFiles.set(`${hostId}:${path}`, Buffer.from(content, contentEncoding ?? "utf8"));
      return {};
    },
  } satisfies Parameters<typeof attachmentCopier>[0]["sdk"]["files"] & Parameters<typeof attachmentHandlers>[0]["sdk"]["files"];

  /**
   * The commit bb cuts a new environment's branch from, as it resolves the base it was given; or why
   * it can't. A worktree's named base is a local branch, or `origin/<branch>`, which bb fetches; a bare
   * name with no local branch is an invalid reference, and bb fetches no commit (bb-facts P1b, P2). A
   * sandbox clones from origin, so its base must be there in either form (SH2).
   */
  function cutFrom(environment: SpawnArgs["environment"]): { tip: string } | { error: string } {
    const named = (name: string, tip: string | undefined) => (tip === undefined ? { error: `git worktree add failed: fatal: invalid reference: ${name}` } : { tip });
    const onOrigin = (name: string) => repo.origin.get(name.replace(/^origin\//, ""));
    if (environment?.type === "host" && environment.workspace?.type === "managed-worktree" && environment.workspace.baseBranch?.kind === "named") {
      const { name } = environment.workspace.baseBranch;
      return named(name, name.startsWith("origin/") ? onOrigin(name) : repo.local.get(name));
    }
    // As bb does, a fresh worktree of the default branch fetches origin first and starts at origin's tip, even when the local branch is behind (bb-facts P4).
    if (environment?.type === "host" && environment.workspace?.type === "managed-worktree") {
      const branch = environmentRecords.defaultBranch ?? "main";
      return named(`origin/${branch}`, onOrigin(branch));
    }
    const inputs: unknown = environment?.type === "provider" ? environment.inputs : null;
    const base = z.object({ branch: z.object({ baseBranch: z.string() }) }).safeParse(inputs);
    return base.success ? named(base.data.branch.baseBranch, onOrigin(base.data.branch.baseBranch)) : { tip: HEAD };
  }

  /**
   * bb provisions a new thread's environment: it cuts the thread's branch from its base as the
   * repository has it now (a worktree of the default branch from origin's), and checks it out; or,
   * for a base it can't resolve, says why, and makes no environment and no branch.
   */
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
    /** The last live thread of the environment was archived: a sandbox is destroyed within seconds (SH5), while a worktree stays a few minutes (SH1). */
    lastThreadArchived(environmentId: string): void {
      if (kinds.sandboxes.has(environmentId)) environmentRecords.destroyed.add(environmentId);
    },
    /** The agent commits in `environmentId`: its head moves, and a worktree's branch checked out with it, as both are one ref. */
    commit(environmentId: string, sha: string): void {
      const branch = git.checkouts.get(environmentId);
      git.heads.set(environmentId, sha);
      if (kinds.worktrees.has(environmentId) && branch !== undefined) repo.local.set(branch, sha);
    },
    /** The agent pushes the branch checked out in `environmentId` to origin, at its head; returns the branch, null when none is checked out. */
    push(environmentId: string): string | null {
      const branch = git.checkouts.get(environmentId);
      if (branch === undefined) return null;
      repo.origin.set(branch, git.heads.get(environmentId) ?? HEAD);
      return branch;
    },
  };
}
