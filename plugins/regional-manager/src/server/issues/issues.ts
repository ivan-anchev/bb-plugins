import type { z } from "zod";
import type { Agent, AgentId } from "../../model/agent/agent.ts";
import { sameModel, type CatalogRouting, type Execution, type RequestedExecution } from "../../model/agent/execution.ts";
import { latestChecked } from "../../model/agent/handoff.ts";
import { verifierProblem, type Issue, type IssueId, type managerStatusSchema, type NewIssue } from "../../model/issue/issue.ts";
import { blockedBy, closesOf, newlyReady, relationsOf, type Related } from "../../model/issue/relations.ts";
import { headlineText, STATUS_LABELS, type IssueView } from "../../model/issue/status.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Check } from "../../model/verdict/check.ts";
import { prRef } from "../../model/verdict/pr.ts";
import { capAccepts, capMovesText, capQuestionsOf } from "../../model/verdict/rounds/cap.ts";
import { checkedPr, ciFailedAt, failedOnReviewOnly, type PrOfBranch, failurePhrases, failureReasons, outcome, type Outcome } from "../../model/verdict/verdict.ts";
import { executionText } from "../agents/agents.ts";
import type { EnvironmentThread } from "../agents/environments.ts";
import { listedThreads, type ListBb } from "../agents/threads.ts";
import { resolvedExecution, type CatalogBb } from "../execution/catalog.ts";
import type { Rewording } from "../../model/feed/log-event.ts";
import type { DependencyChange, IssueEdit } from "../store/issue/issues-store.ts";
import type { Store } from "../store/store.ts";
import type { CurrentViews } from "./views/current-views.ts";
import { readIssues, type FactsBb, type FactsStore, type IssueRead } from "./views/issue-facts.ts";
import { checkersNote, issueText, jiraNote } from "./issue-text.ts";
import { searchIssues, type Found } from "./search/issue-search.ts";

type IssuesBb = FactsBb & ListBb<EnvironmentThread> & CatalogBb & { pluginId: string; sdk: { threads: { output(args: { threadId: string }): Promise<{ output: string | null }> } } };

type Deps = {
  bb: IssuesBb;
  store: FactsStore & Pick<Store, "issue" | "insertIssue" | "updateIssue" | "record" | "check" | "agent" | "finalChecks" | "issueDecisions" | "commentsOf">;
  views: Pick<CurrentViews, "whileCurrent">;
  onChange(id: CoordinatorId): void;
};

type IssueRequest = Omit<NewIssue, "verifier" | "reviewer"> & { verifier?: RequestedExecution; reviewer?: RequestedExecution };

type IssueChange = Partial<Pick<Issue, "kind" | "title" | "description" | "doneCriteria" | "jira" | "parentId">> & {
  brief?: string;
  decision?: string;
  verifier?: RequestedExecution | null;
  reviewer?: RequestedExecution | null;
  status?: z.infer<typeof managerStatusSchema>;
  dependsOn?: DependencyChange;
  reworded?: readonly Rewording[];
};

type Refused = { refused: string };

export type Accepted = { followUpId: IssueId | null; holder: AgentId | null };

const OVERTAKEN = "your issues kept changing while they were read, so nothing was written. Try again.";

export type Issues = ReturnType<typeof createIssues>;

export function createIssues({ bb, store, views: current, onChange }: Deps) {
  async function placeOf(issue: Issue | null): Promise<{ routing: CatalogRouting; where: string }> {
    const holder = issue === null ? null : holderOf(issue);
    const threadId = holder?.threadId ?? null;
    const environmentId = threadId === null ? null : ((await listedThreads<EnvironmentThread>(bb, [threadId])).get(threadId)?.environmentId ?? null);
    return holder === null || environmentId === null ? { routing: {}, where: "On bb's primary machine" } : { routing: { environmentId }, where: `In ${holder.id}'s environment` };
  }

  async function changedChecker(issue: Issue | null, requested: RequestedExecution | null | undefined): Promise<Execution | Refused | null | undefined> {
    if (requested === undefined || requested === null) return requested;
    const { routing, where } = await placeOf(issue);
    const resolved = await resolvedExecution(bb, routing, requested);
    return "refused" in resolved ? { refused: `${where}: ${resolved.refused}` } : resolved;
  }

  const holderOf = (issue: Issue): Agent | null => store.agents(issue.coordinatorId).find((agent) => agent.issueId === issue.id && agent.ended === null) ?? null;

  const viewsOf = async (coordinatorId: CoordinatorId): Promise<IssueView[]> => (await readIssues(bb, store, coordinatorId)).map(({ view }) => view);

  function statusEdit(issue: Issue, view: IssueView, status: NonNullable<IssueChange["status"]>, decision: string | undefined, at: number): IssueEdit | Refused {
    const now = `${issue.id} is ${STATUS_LABELS[view.status]} (${headlineText(view)})`;
    if (status === "done") return doneEdit(view, now, at);
    if (status === "in-review") return acceptEdit(view, decision);
    const holder = holderOf(issue);
    if (holder !== null) return { refused: `${holder.id} holds ${issue.id}, so it can't be ${status === "canceled" ? "canceled" : `moved to ${STATUS_LABELS[status]}`}. Stop ${holder.id} with agent_stop first.` };
    if (view.status === "done") return { refused: `${now}, and Done is final.` };
    if (status !== "canceled") return { rest: status, closed: null };
    return { closed: view.issue.closed?.as === "canceled" ? view.issue.closed : { as: "canceled", at } };
  }

  function acceptEdit(view: IssueView, decision: string | undefined): IssueEdit | Refused {
    const { id } = view.issue;
    if (decision === undefined) return { refused: `${id} wasn't accepted: an accept into In review needs a decision saying why its work is accepted as it is. Send status "in-review" again with decision.` };
    const closed = closedRefusal(view);
    if (closed !== null) return { refused: closed };
    if (view.capLock !== null) {
      const { cap, id: question } = view.capLock;
      return { refused: `${id} failed verification ${cap} times, so the plugin asked the user (${question}), and until they answer, accepting it is theirs to decide there. Once they answer, accept it if that is their call. ${capMovesText(id, question, view)}` };
    }
    const latest = latestChecked(store.record(view.issue.coordinatorId, id));
    if (latest === null) return { refused: `${id} has no done handoff with a verdict, so there is no failure to accept.` };
    const atCap = capAccepts(capQuestionsOf(store.decisions(view.issue.coordinatorId), id));
    const problem = acceptProblem(latest.check, id, atCap, (branch) => store.prOfBranch(view.issue.coordinatorId, branch)?.snapshot ?? null);
    return problem === null ? { accept: latest.check.id } : { refused: problem };
  }

  return {
    async create(coordinatorId: CoordinatorId, { verifier: requestedVerifier, reviewer: requestedReviewer, ...plan }: IssueRequest): Promise<{ issue: Issue; blockedBy: Related[] } | Refused> {
      const problem = verifierProblem(plan.kind, requestedVerifier !== undefined);
      if (problem !== null) return { refused: `No issue filed: ${problem}. Leave verifier out.` };
      const verifier = (await changedChecker(null, requestedVerifier)) ?? null;
      if (verifier !== null && "refused" in verifier) return { refused: `No issue filed. ${verifier.refused}` };
      const reviewer = (await changedChecker(null, requestedReviewer)) ?? null;
      if (reviewer !== null && "refused" in reviewer) return { refused: `No issue filed. ${reviewer.refused}` };
      const file = (views: IssueView[]) => ({ filed: store.insertIssue(coordinatorId, { ...plan, verifier, reviewer }, closesOf(views), Date.now()), views });
      const written = plan.dependsOn.length === 0 && plan.parentId === null ? { acted: file([]) } : await current.whileCurrent(coordinatorId, file);
      if (written === null) return { refused: `No issue filed: ${OVERTAKEN}` };
      const { filed, views } = written.acted;
      if ("refused" in filed) return { refused: `No issue filed: ${filed.refused}` };
      onChange(coordinatorId);
      const parent = plan.parentId === null ? null : viewOf(views, plan.parentId).issue;
      return { issue: filed.issue, blockedBy: blockedBy(filed.issue, parent, (id) => viewOf(views, id).status) };
    },

    async update(issue: Issue, { verifier: requestedVerifier, reviewer: requestedReviewer, status, dependsOn, decision, ...plan }: IssueChange): Promise<{ issue: Issue; note: string | null; nowReady: IssueId[]; accepted: Accepted | null } | Refused> {
      const verifier = await changedChecker(null, requestedVerifier);
      if (verifier !== undefined && verifier !== null && "refused" in verifier) return verifier;
      const reviewer = await changedChecker(issue, requestedReviewer);
      if (reviewer !== undefined && reviewer !== null && "refused" in reviewer) return reviewer;
      const write = (before: IssueView[] | null): { issue: Issue; before: IssueView[] | null; accepted: Accepted | null } | Refused => {
        const at = Date.now();
        const statusChange = before === null || status === undefined ? {} : statusEdit(issue, viewOf(before, issue.id), status, decision, at);
        if ("refused" in statusChange) return statusChange;
        const holder = holderOf(issue);
        if (verifier !== undefined && verifier !== null && holder !== null && sameModel(verifier, holder.execution)) {
          return {
            refused: `${holder.id} holds ${issue.id} on ${executionText(holder.execution)}, so a verifier on it couldn't check that work independently. Name another model, or stop ${holder.id} with agent_stop and start an agent on another execution.`,
          };
        }
        const edit: IssueEdit = {
          ...plan,
          ...statusChange,
          ...(dependsOn === undefined ? {} : { dependsOn }),
          ...(verifier === undefined ? {} : { verifier }),
          ...(reviewer === undefined ? {} : { reviewer }),
          ...(decision === undefined ? {} : { decision: { text: decision, at } }),
        };
        const updated = store.updateIssue(issue.coordinatorId, issue.id, edit, { requireUnheld: status !== undefined && status !== "done" && status !== "in-review", closes: closesOf(before ?? []), at });
        if ("refused" in updated) return updated;
        return { issue: updated.issue, before, accepted: updated.accepted === null ? null : { ...updated.accepted, holder: holder?.id ?? null } };
      };
      const written = status === undefined && dependsOn === undefined && plan.parentId === undefined ? { acted: write(null) } : await current.whileCurrent(issue.coordinatorId, write);
      if (written === null) return { refused: `${issue.id} is unchanged: ${OVERTAKEN}` };
      if ("refused" in written.acted) return written.acted;
      const { issue: updated, before, accepted } = written.acted;
      onChange(issue.coordinatorId);
      const nowReady = before === null ? [] : newlyReady(before, await viewsOf(issue.coordinatorId));
      const notes = [checkersNote(updated, { verifier: requestedVerifier !== undefined, reviewer: requestedReviewer !== undefined }), plan.jira === undefined ? null : jiraNote(updated)].filter((note) => note !== null);
      return { issue: updated, note: notes.length === 0 ? null : notes.join(" "), nowReady, accepted };
    },

    async read(issue: Issue): Promise<string> {
      const { coordinatorId, id } = issue;
      const reads = await readIssues(bb, store, coordinatorId);
      const read = readOf(reads, id);
      const agents = store.agents(coordinatorId).filter((agent) => agent.issueId === id);
      const output = read.threadId === null ? null : (await bb.sdk.threads.output({ threadId: read.threadId })).output;
      const views = reads.map(({ view }) => view);
      const record = { handed: read.record, finalChecks: store.finalChecks(coordinatorId, id) };
      return issueText(read, relationsOf(views, read.view.issue), agents, record, store.issueDecisions(coordinatorId, id), store.commentsOf(coordinatorId, id), output, { agents: () => store.agents(coordinatorId) }, bb.pluginId);
    },

    async search(coordinatorId: CoordinatorId, query: string): Promise<Found[]> {
      const reads = await readIssues(bb, store, coordinatorId);
      return searchIssues(
        reads.map((read) => ({ read, decisions: store.issueDecisions(coordinatorId, read.view.issue.id) })),
        query,
      );
    },
  };
}

function acceptProblem(latest: Check, id: IssueId, atCap: boolean, prOf: PrOfBranch): string | null {
  const { verdict, subject, acceptedAt } = latest;
  if (acceptedAt !== null) return `${id}'s latest verdict was accepted already, so nothing changed.`;
  const result = outcome(verdict);
  if (result === "pending" || result === "waiting-for-ci") return `${id}'s latest done handoff is still being checked, so there is no failed verdict to accept yet. Wait for its verdict, which crew_catch_up brings you.`;
  if (result !== "fail") return `${id}'s latest verdict didn't fail (${OUTCOME_WORDS[result]}), so there is no failure on review findings to accept.`;
  if (verdict.state !== "returned") throw new Error(`${id}'s failed verdict hasn't returned.`);
  if (atCap) return null;
  if (!failedOnReviewOnly(verdict)) return `${id}'s latest verdict failed on more than review findings (${notReviewOnly(verdict)}), so it can't be accepted as it is: before the user answers at its cap, only a failure on review findings alone can. ${FIX_IT}`;
  const pr = checkedPr(subject, prOf);
  return pr !== null && ciFailedAt(subject, pr) ? `CI failed on ${prRef(pr)} at ${verdict.headSha.slice(0, 7)}, the commit ${id}'s latest verdict checked, so it can't be accepted as it is. ${FIX_IT}` : null;
}

function notReviewOnly(verdict: Extract<Check["verdict"], { state: "returned" }>): string {
  const reasons = failureReasons(verdict).filter(({ kind }) => kind !== "must-fix");
  const criteria = reasons.flatMap((reason) => (reason.kind === "criteria" ? [`${reason.failed} of ${reason.of} criteria didn't pass`] : []));
  return [...failurePhrases(reasons, "handoff"), ...criteria].join("; ");
}

const OUTCOME_WORDS: Record<Exclude<Outcome, "fail" | "pending" | "waiting-for-ci">, string> = {
  pass: "it passed",
  unverified: "it was made with verification off",
  "could-not-run": "it couldn't be had",
  superseded: "a newer handoff replaced it",
};

const FIX_IT = "Message its agent with agent_message, stop it and start a fresh agent on the issue with agent_start, or ask the user.";

function doneEdit(view: IssueView, now: string, at: number): IssueEdit | Refused {
  if (view.status !== "in-review") return { refused: `${now}, so it can't be marked Done: only an issue In review can.` };
  if (view.placing !== null && view.placing.acceptedAt !== null) {
    return { refused: `${now}: it was accepted as it is, so it stays In review, its pull request watched and what depends on it blocked, until that pull request merges, which makes it Done. Wait for the merge; it is never marked Done before.` };
  }
  return { closed: { as: "accepted", at } };
}

function closedRefusal(view: IssueView): string | null {
  const now = `${view.issue.id} is ${STATUS_LABELS[view.status]} (${headlineText(view)})`;
  if (view.status === "done") return `${now}, and Done is final, so there is nothing to accept.`;
  return view.status === "canceled" ? `${now}, so it can't be accepted. Reopen it with status "todo" first if its work is wanted, then accept it.` : null;
}

function viewOf(views: readonly IssueView[], id: IssueId): IssueView {
  const view = views.find(({ issue }) => issue.id === id);
  if (view === undefined) throw new Error(`The issue ${id} is missing.`);
  return view;
}

function readOf(reads: readonly IssueRead[], id: IssueId): IssueRead {
  const read = reads.find(({ view }) => view.issue.id === id);
  if (read === undefined) throw new Error(`The issue ${id} is missing.`);
  return read;
}
