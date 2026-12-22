import { issueBranch, type Agent } from "../../model/agent/agent.ts";
import type { Issue } from "../../model/issue/issue.ts";
import { shipsCode } from "../../model/issue/kind.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { ciRunning, type BranchesRead, type PrRead } from "../../model/verdict/pr.ts";
import { threadsById } from "../agents/threads.ts";
import type { Inbox } from "../inbox/inbox.ts";
import type { Store } from "../store/store.ts";
import { parsePrHead, parsePrUrl, prHeadQueryArgs, readGitHub } from "./github/pr-query.ts";
import { createGitLabReader } from "./gitlab/merge-requests.ts";
import type { RunCli } from "./host-command.ts";
import { createLocator, type ForgeRepo, type Located } from "./locate.ts";

const QUIET_POLL_MS = 5 * 60_000;

type ListedThread = { id: string; environmentBranchName: string | null };

type WatchBb = {
  onDispose(hook: () => void): void;
  sdk: {
    threads: { list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<ListedThread[]> };
    projects: { get(args: { projectId: string }): Promise<{ gitRemoteUrl: string | null }> };
  };
};

type Deps = {
  bb: WatchBb;
  store: Pick<Store, "coordinator" | "coordinators" | "issues" | "issue" | "agents" | "prOfBranch" | "waitingForCi" | "latestHandoff" | "record">;
  inbox: Pick<Inbox, "prRead" | "prUnavailable">;
  run: RunCli;
  now(): number;
};

type Watched = { coordinatorId: CoordinatorId; agent: Agent; branch: string; located: Located };

export type PrWatch = ReturnType<typeof createPrWatch>;

export function createPrWatch({ bb, store, inbox, run, now }: Deps) {
  const locator = createLocator(run);
  const readGitLab = createGitLabReader(run);
  let running = false;
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
  });
  let reads: Promise<unknown> = Promise.resolve();
  function serially<T>(read: () => Promise<T>): Promise<T> {
    const next = reads.then(read, read);
    reads = next.catch(() => {});
    return next;
  }

  async function locatedOf(coordinatorId: CoordinatorId): Promise<Located> {
    const coordinator = store.coordinator(coordinatorId);
    if (coordinator === null) throw new Error(`No regional manager ${coordinatorId}.`);
    const { gitRemoteUrl } = await bb.sdk.projects.get({ projectId: coordinator.projectId });
    return locator.locate(gitRemoteUrl);
  }

  async function watched(): Promise<Map<string, Watched[]>> {
    const groups = new Map<string, Watched[]>();
    for (const coordinator of store.coordinators()) {
      const issues = store.issues(coordinator.id);
      const open = issues.filter((issue) => watches(issue, issues));
      const agents = store.agents(coordinator.id).filter((agent) => open.some((issue) => issue.id === agent.issueId));
      if (agents.length === 0) continue;
      const located = await locatedOf(coordinator.id);
      const threads = await threadsById(bb, agents.flatMap(({ threadId }) => (threadId === null ? [] : [threadId])));
      const threadOf = (agent: Agent) => (agent.threadId === null ? null : (threads.get(agent.threadId) ?? null));
      const seen = new Set<string>();
      for (const issue of open) {
        const on = issueBranch(agents.filter((agent) => agent.issueId === issue.id), threadOf, store.record(coordinator.id, issue.id));
        if (on === null) continue;
        const { agent, branch } = on;
        if (seen.has(branch) || finished(coordinator.id, branch, agent)) continue;
        seen.add(branch);
        const key = groupKey(coordinator.id, located);
        groups.set(key, [...(groups.get(key) ?? []), { coordinatorId: coordinator.id, agent, branch, located }]);
      }
    }
    return groups;
  }

  const latestHandoffOf = (agent: Agent) => store.latestHandoff(agent.coordinatorId, agent.id)?.handoff.id ?? null;

  function finished(coordinatorId: CoordinatorId, branch: string, agent: Agent): boolean {
    const status = store.prOfBranch(coordinatorId, branch);
    if (status === null || status.snapshot === null || status.snapshot.state === "open") return false;
    return status.handoffAtRead === latestHandoffOf(agent);
  }

  function due(branches: readonly Watched[], now: number): boolean {
    return branches.some(({ coordinatorId, agent, branch }) => {
      const status = store.prOfBranch(coordinatorId, branch);
      if (status === null || store.waitingForCi(coordinatorId, agent.id).length > 0) return true;
      return (status.snapshot !== null && ciRunning(status.snapshot)) || now - status.polledAt >= QUIET_POLL_MS;
    });
  }

  async function read(repo: ForgeRepo, branches: readonly string[]): Promise<BranchesRead> {
    switch (repo.forge) {
      case "github":
        return readGitHub(run, repo.path, branches);
      case "gitlab": {
        const result = await readGitLab(repo, branches);
        if (result.kind === "unavailable") locator.forget(repo.host);
        return result;
      }
      default:
        return repo satisfies never;
    }
  }

  async function poll(branches: readonly Watched[], now: number): Promise<void> {
    const [first] = branches;
    if (first === undefined) return;
    const { located } = first;
    const reading = branches.map((watched) => ({ ...watched, handoffAtRead: latestHandoffOf(watched.agent) }));
    const result: BranchesRead = located.kind === "on-forge" ? await read(located.repo, [...new Set(branches.map(({ branch }) => branch))]) : { kind: "unavailable", unavailable: located.unavailable };
    for (const { coordinatorId, agent, branch, handoffAtRead } of reading) {
      if (disposed) return;
      const issue = store.issue(coordinatorId, agent.issueId);
      if (issue === null || !watches(issue, store.issues(coordinatorId))) continue;
      if (located.kind === "no-remote" && store.waitingForCi(coordinatorId, agent.id).length === 0) continue;
      if (result.kind === "read") inbox.prRead(coordinatorId, branch, { issueId: agent.issueId, agentId: agent.id }, result.prs.get(branch) ?? null, handoffAtRead, now);
      else inbox.prUnavailable(coordinatorId, branch, result.unavailable, now);
    }
  }

  async function readOne(coordinatorId: CoordinatorId, agent: Agent, branch: string): Promise<PrRead> {
    const located = await locatedOf(coordinatorId);
    if (located.kind !== "on-forge") return { kind: "unread", reason: located.unavailable.reason };
    const handoffAtRead = latestHandoffOf(agent);
    const result = await read(located.repo, [branch]);
    if (result.kind === "unavailable") {
      inbox.prUnavailable(coordinatorId, branch, result.unavailable, now());
      return { kind: "unread", reason: result.unavailable.reason };
    }
    const pr = result.prs.get(branch) ?? null;
    inbox.prRead(coordinatorId, branch, { issueId: agent.issueId, agentId: agent.id }, pr, handoffAtRead, now());
    return { kind: "read", pr };
  }

  return {
    async tick(at: number): Promise<void> {
      if (disposed || running) return;
      running = true;
      try {
        await serially(async () => {
          for (const branches of (await watched()).values()) {
            if (disposed) return;
            if (due(branches, at)) await poll(branches, at);
          }
        });
      } finally {
        running = false;
      }
    },

    readNow: (coordinatorId: CoordinatorId, agent: Agent, branch: string): Promise<PrRead> => serially(() => readOne(coordinatorId, agent, branch)),

    async forgeOf(coordinatorId: CoordinatorId): Promise<ForgeRepo | null> {
      const located = await locatedOf(coordinatorId);
      return located.kind === "on-forge" ? located.repo : null;
    },

    async headBranchOf(coordinatorId: CoordinatorId, prUrl: string): Promise<string | null> {
      const named = parsePrUrl(prUrl);
      if (named === null) return null;
      try {
        const located = await locatedOf(coordinatorId);
        if (located.kind !== "on-forge" || located.repo.forge !== "github" || named.repo.toLowerCase() !== located.repo.path.toLowerCase()) return null;
        return parsePrHead(await run("gh", prHeadQueryArgs(located.repo.path, named.number)));
      } catch {
        return null;
      }
    },
  };
}

function watches(issue: Issue, issues: readonly Issue[]): boolean {
  if (!shipsCode(issue.kind)) return false;
  if (issue.closed === null) return true;
  const parent = issues.find(({ id }) => id === issue.parentId);
  return issue.closed.as === "accepted" && parent !== undefined && parent.closed === null;
}

function groupKey(coordinatorId: CoordinatorId, located: Located): string {
  switch (located.kind) {
    case "on-forge":
      return `${located.repo.forge}:${located.repo.host}:${located.repo.path.toLowerCase()}`;
    case "off-forge":
    case "no-remote":
      return `off:${coordinatorId}`;
    default:
      return located satisfies never;
  }
}
