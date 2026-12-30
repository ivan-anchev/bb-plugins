import { issueBranch, type Agent } from "../../../model/agent/agent.ts";
import { acceptedOf, currencyOf, isJudged, type Handed, type Handoff } from "../../../model/agent/handoff.ts";
import { isOpen, type Decision } from "../../../model/decision.ts";
import type { Issue } from "../../../model/issue/issue.ts";
import { issueViews, type HolderThread, type IssueFacts, type IssueView, type Standing } from "../../../model/issue/status.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { Store } from "../../store/store.ts";
import { endedSince, isLive, latestTurnSeq, threadsById, type ListBb, type TurnEndsBb, type TurnsBb } from "../../agents/threads.ts";

type ListedThread = HolderThread & { id: string; environmentId: string | null; environmentBranchName: string | null; archivedAt: number | null; deletedAt: number | null };

export type FactsBb = ListBb<ListedThread> & TurnsBb & TurnEndsBb;

export type FactsStore = Pick<Store, "issues" | "agents" | "decisions" | "record" | "prOfBranch" | "finalChecks" | "openChecks">;

export type IssueRead = { view: IssueView; agent: Agent | null; threadId: string | null; environmentId: string | null; branch: string | null; record: readonly Handed[] };

export const readIssues = async (bb: FactsBb, store: FactsStore, coordinatorId: CoordinatorId): Promise<IssueRead[]> => (await readBoard(bb, store, coordinatorId)).reads;

export async function readBoard(bb: FactsBb, store: FactsStore, coordinatorId: CoordinatorId): Promise<{ reads: IssueRead[]; decisions: Decision[] }> {
  const issues = store.issues(coordinatorId);
  const agents = store.agents(coordinatorId);
  const verifiers = store.openChecks().flatMap(({ coordinatorId: of, issueId, verdict }) => (of === coordinatorId && verdict.state === "running" ? [{ issueId, threadId: verdict.verifierThreadId }] : []));
  const threads = await threadsById(bb, [...agents.flatMap(({ threadId }) => (threadId === null ? [] : [threadId])), ...verifiers.map(({ threadId }) => threadId)]);
  const threadOf = (agent: Agent): ListedThread | null => (agent.threadId === null ? null : (threads.get(agent.threadId) ?? null));
  const decisions = store.decisions(coordinatorId);

  const reads = await Promise.all(
    issues.map(async (issue) => {
      const record = store.record(coordinatorId, issue.id);
      const own = agents.filter((agent) => agent.issueId === issue.id);
      const latest = own.at(-1) ?? null;
      const branch = issueBranch(own, threadOf, record)?.branch ?? null;
      const facts: IssueFacts = {
        issue,
        holder: await holderOf(bb, own, threadOf, record),
        ended: endedBy(latest, record),
        accepted: acceptedOf(record),
        pr: branch === null ? null : (store.prOfBranch(coordinatorId, branch)?.snapshot ?? null),
        openDecisions: decisions.filter((decision) => decision.issueId === issue.id && isOpen(decision)),
        finalCheck: store.finalChecks(coordinatorId, issue.id).at(-1) ?? null,
        verifierAsks: verifiers.some(({ issueId, threadId }) => issueId === issue.id && threads.get(threadId)?.hasPendingInteraction === true),
      };
      const listed = latest === null ? null : threadOf(latest);
      const environmentId = listed?.environmentId ?? latest?.checkout.environmentId ?? null;
      return { facts, agent: latest, threadId: listed !== null && isLive(listed) ? listed.id : null, environmentId, branch, record };
    }),
  );
  const views = issueViews(reads.map(({ facts }) => facts));
  return { reads: reads.map(({ facts: _, ...read }, i) => ({ view: viewAt(views, i), ...read })), decisions };
}

async function holderOf(bb: TurnsBb & TurnEndsBb, own: readonly Agent[], threadOf: (agent: Agent) => ListedThread | null, record: readonly Handed[]): Promise<IssueFacts["holder"]> {
  const agent = own.find(({ ended }) => ended === null);
  if (agent === undefined) return null;
  const listed = threadOf(agent);
  const thread = listed !== null && isLive(listed) ? listed : null;
  const latest = record.filter(({ handoff }) => handoff.agentId === agent.id).at(-1) ?? null;
  return { agent, thread, current: thread === null || latest === null ? null : await standingOf(bb, thread, latest) };
}

async function standingOf(bb: TurnsBb & TurnEndsBb, thread: ListedThread, latest: Handed): Promise<Standing | null> {
  const { handoff } = latest;
  if (isJudged(handoff)) return handoff.standsThrough === null ? null : { handed: latest, overtaken: await isOvertaken(bb, thread, handoff) };
  if (thread.status !== "idle") return null;
  return currencyOf(handoff, await latestTurnSeq(bb, thread.id)) === "current" ? { handed: latest, overtaken: false } : null;
}

async function isOvertaken(bb: TurnEndsBb, thread: ListedThread, handoff: Handoff): Promise<boolean> {
  switch (thread.status) {
    case "idle":
    case "error":
      return false;
    case "pending":
    case "starting":
    case "active":
    case "stopping":
      return await endedSince(bb, thread.id, handoff.turnSeq);
    default:
      thread.status satisfies never;
      return false;
  }
}

function endedBy(latest: Agent | null, record: readonly Handed[]): IssueFacts["ended"] {
  const ended = latest?.ended ?? null;
  if (ended === null) return null;
  return { how: ended.how, left: record.find(({ handoff }) => handoff.id === ended.left) ?? null };
}

function viewAt(views: readonly IssueView[], i: number): IssueView {
  const view = views[i];
  if (view === undefined) throw new Error(`No view for issue ${i}`);
  return view;
}

export async function readIssue(bb: FactsBb, store: FactsStore, issue: Pick<Issue, "coordinatorId" | "id">): Promise<IssueRead> {
  const read = (await readIssues(bb, store, issue.coordinatorId)).find(({ view }) => view.issue.id === issue.id);
  if (read === undefined) throw new Error(`The issue ${issue.id} of ${issue.coordinatorId} is missing.`);
  return read;
}
