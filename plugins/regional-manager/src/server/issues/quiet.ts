import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { holderOf, type AgentId } from "../../model/agent/agent.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId, Role } from "../../model/role.ts";
import { stopThreads, threadsById, type StopBb } from "../agents/threads.ts";
import type { Store } from "../store/store.ts";

type QueuedMessage = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["queuedMessages"]["list"]>>[number];

export type QuietBb = StopBb & {
  sdk: {
    threads: {
      queuedMessages: {
        list(args: { threadId: string }): Promise<Pick<QueuedMessage, "id" | "senderThreadId" | "state" | "content">[]>;
        delete(args: { threadId: string; queuedMessageId: string }): Promise<unknown>;
      };
    };
  };
};

type QuietStore = Pick<Store, "coordinator" | "agents" | "issueThreads" | "roleOfThread" | "markNudged">;

export type GivenTo = { kind: "new-agent" } | { kind: "thread"; threadId: string | null };

export type Withdrawn = { to: AgentId; text: string };

type Left = { to: string; what: string; owed: boolean };

export type Quieted = { withdrawn: Withdrawn[]; stopped: string[] } & (
  | { kind: "quiet" }
  | { kind: "left"; left: Left[] }
  | { kind: "unstopped"; unstopped: { thread: string; why: string }[] }
);

export type Unquiet = Exclude<Quieted, { kind: "quiet" }>;

type IssueThread = { threadId: string; agentId: AgentId | null; kind: Role["kind"] };

export async function quietIssue(bb: QuietBb, store: QuietStore, coordinatorId: CoordinatorId, issueId: IssueId, to: GivenTo): Promise<Quieted> {
  const coordinator = store.coordinator(coordinatorId);
  if (coordinator === null) throw new Error(`The regional manager ${coordinatorId} is missing.`);
  const threads = store.issueThreads(coordinatorId, issueId).filter(({ threadId }) => to.kind === "new-agent" || threadId !== to.threadId);
  const named = (threadId: string): string => {
    const thread = threads.find((one) => one.threadId === threadId);
    if (thread === undefined) throw new Error(`${threadId} is not a thread of ${issueId}.`);
    return threadName(thread);
  };
  const owedTo = to.kind === "new-agent" ? null : (holderOf(store.agents(coordinatorId), issueId)?.threadId ?? null);
  const { withdrawn, left } = await withdrawQueued(bb, store, coordinator.workThreadId, threads, owedTo);
  if (left.length > 0) return { kind: "left", withdrawn, stopped: [], left };
  const { stopped, unstopped } = await stopThreads(bb, threads.map(({ threadId }) => threadId));
  for (const threadId of stopped) oweReminder(store, threadId, true);
  const done = { withdrawn, stopped: stopped.map(named) };
  if (unstopped.length > 0) return { kind: "unstopped", ...done, unstopped: unstopped.map(({ threadId, why }) => ({ thread: named(threadId), why })) };
  return { kind: "quiet", ...done };
}

async function withdrawQueued(
  bb: QuietBb,
  store: QuietStore,
  managerThreadId: string,
  threads: IssueThread[],
  owedTo: string | null,
): Promise<{ withdrawn: Withdrawn[]; left: Left[] }> {
  const ours = new Set([managerThreadId, ...threads.map((thread) => thread.threadId)]);
  const queue = bb.sdk.threads.queuedMessages;
  const fromManager = ({ senderThreadId }: { senderThreadId: string | null }): boolean => senderThreadId === managerThreadId;
  const listed = await threadsById(bb, threads.map(({ threadId }) => threadId));
  const kept = threads.filter(({ threadId }) => listed.get(threadId)?.deletedAt === null);
  const settled = await Promise.allSettled(
    kept.map(async (thread) => {
      const { threadId, agentId } = thread;
      const owed = threadId === owedTo;
      const mine = owed ? [] : (await queue.list({ threadId })).filter((message) => bbSends(message) && message.senderThreadId !== null && ours.has(message.senderThreadId));
      const reminder = agentId === null && mine.some(fromManager);
      if (reminder) oweReminder(store, threadId, true);
      const deleted = await Promise.all(mine.map(({ id }) => queue.delete({ threadId, queuedMessageId: id }).then(() => true, () => false)));
      const still = (await queue.list({ threadId })).filter(bbSends);
      if (reminder && still.some(fromManager)) oweReminder(store, threadId, false);
      return {
        withdrawn: agentId === null ? [] : mine.filter((message, i) => deleted[i] && fromManager(message)).map(({ content }) => ({ to: agentId, text: textOf(content) })),
        left: still.map(({ senderThreadId }) => ({ to: threadName(thread), what: senderText(managerThreadId, ours, senderThreadId, agentId === null), owed })),
      };
    }),
  );
  const failed = settled.find((one): one is PromiseRejectedResult => one.status === "rejected");
  if (failed !== undefined) throw failed.reason;
  const each = settled.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
  return { withdrawn: each.flatMap((one) => one.withdrawn), left: each.flatMap((one) => one.left) };
}

function oweReminder(store: QuietStore, verifierThreadId: string, owed: boolean): void {
  const role = store.roleOfThread(verifierThreadId);
  if (role?.kind === "verifier") store.markNudged(role.checkId, verifierThreadId, !owed);
}

function senderText(managerThreadId: string, ours: ReadonlySet<string>, senderThreadId: string | null, toVerifier: boolean): string {
  if (senderThreadId === managerThreadId) return toVerifier ? "the plugin's reminder" : "your message";
  if (senderThreadId === null) return "a message from the user";
  return ours.has(senderThreadId) ? `findings from the verifier @thread:${senderThreadId}` : `a message from @thread:${senderThreadId}`;
}

export function unquietText(unquiet: Unquiet): string {
  return `${didText(unquiet)}${reasonText(unquiet)}`;
}

function reasonText(unquiet: Unquiet): string {
  switch (unquiet.kind) {
    case "left": {
      const queued = unquiet.left.filter(({ owed }) => !owed).map(({ what, to }) => `${what} queued for ${to}`);
      const owed = unquiet.left.filter(({ owed }) => owed).map(({ what, to }) => `${to} is still to get ${what} from bb's queue`);
      return [...(queued.length === 0 ? [] : [`bb still has ${queued.join(", and ")} and couldn't take it back`]), ...owed].join(", and ");
    }
    case "unstopped":
      return unquiet.unstopped.map(({ thread, why }) => `${thread} ${why}`).join(", and ");
    default:
      return unquiet satisfies never;
  }
}

export function didText({ withdrawn, stopped }: Pick<Quieted, "withdrawn" | "stopped">): string {
  const to = recipientsText(withdrawn);
  const took = withdrawn.length === 0 ? [] : [`took back ${withdrawn.length === 1 ? "your message" : `your ${withdrawn.length} messages`} to ${to}, which ${to} never got`];
  const did = [...took, ...(stopped.length === 0 ? [] : [`stopped ${stopped.join(" and ")}`])].join(" and ");
  return did === "" ? "" : `${did.charAt(0).toUpperCase()}${did.slice(1)}, but `;
}

export const recipientsText = (messages: readonly { to: string }[]): string => [...new Set(messages.map(({ to }) => to))].join(" and ");

const threadName = ({ threadId, agentId, kind }: IssueThread): string => agentId ?? `the ${kind} @thread:${threadId}`;

const textOf = (content: QueuedMessage["content"]): string => content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

const bbSends = ({ state }: { state: string }): boolean => state !== "failed_exhausted";
