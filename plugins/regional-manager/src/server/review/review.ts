import type { BbPluginApi, PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../error-text.ts";
import { sameModel, type Execution } from "../../model/agent/execution.ts";
import type { HandoffCheck, CheckId } from "../../model/verdict/check.ts";
import { numberedText } from "../../model/verdict/review.ts";
import { unfixed } from "../../model/verdict/rounds/delta.ts";
import type { AgentId } from "../../model/agent/agent.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import { handingAgent } from "../agents/handing-agent.ts";
import { isRunning, listedThreads, stopThreads, type StopBb } from "../agents/threads.ts";
import { resolvedExecution, type CatalogBb } from "../execution/catalog.ts";
import { threadExecution, type ThreadExecutionBb } from "../execution/thread-execution.ts";
import type { Busy, IssueTurns } from "../issues/issue-turns.ts";
import { CREW_FILE, type MemoryRoot } from "../memory/memory-files.ts";
import type { CheckerRequest, Spawner } from "../spawn.ts";
import type { ReviewFrom, ReviewReport } from "../store/issue/checks-store.ts";
import type { Store } from "../store/store.ts";
import type { AsksBb } from "../hidden/asks.ts";
import { verifierExecution, type VerifierChoice } from "../verify/verifier-model.ts";
import { watchHidden, type ActivityBb } from "../hidden/watch.ts";
import { numbersRefusal } from "../tools/tool-kit.ts";
import { checkedIssue, scopeOf, type Scope } from "./checker-brief.ts";
import type { ReviewInput } from "./review-tool.ts";
import { reviewerBrief, scopeParts } from "./reviewer-brief.ts";

type ThreadRow = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["list"]>>[number];

type ListedThread = Pick<ThreadRow, "id" | "environmentId" | "status" | "hasPendingInteraction" | "createdAt" | "archivedAt" | "deletedAt">;

type ReviewBb = CatalogBb &
  ThreadExecutionBb &
  AsksBb &
  ActivityBb &
  StopBb & {
    log: Pick<PluginLogger, "warn">;
    sdk: {
      threads: { list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<ListedThread[]> };
      environments: { get(args: { environmentId: string }): Promise<{ defaultBranch: string | null }> };
    };
  };

type Deps = {
  bb: ReviewBb;
  store: Pick<Store, "check" | "agent" | "issue" | "coordinator" | "issueDecisions" | "record" | "finalChecks" | "missReview" | "receiveReview" | "rescopeReview">;
  spawner: Pick<Spawner, "checker">;
  memory: MemoryRoot;
  turns: IssueTurns;
  now(): number;
};

type Received = "recorded" | "not-running" | { refused: string };

export type Review = ReturnType<typeof createReview>;

export function createReview({ bb, store, spawner, memory, turns, now }: Deps) {
  async function miss(check: HandoffCheck, from: ReviewFrom, reason: string): Promise<void> {
    if (!store.missReview(check.id, from, reason, now()) || from.state !== "running") return;
    const { unstopped } = await stopThreads(bb, [from.reviewerThreadId]);
    for (const { why } of unstopped) bb.log.warn(`The reviewer ${from.reviewerThreadId} of check ${check.id}, whose review was missed, ${why}; nothing waits on it.`);
  }

  async function requestFor(check: HandoffCheck): Promise<CheckerRequest | { none: string }> {
    const coordinator = store.coordinator(check.coordinatorId);
    if (coordinator === null) throw new Error(`The regional manager ${check.coordinatorId} of ${check.issueId} is missing.`);
    const agent = handingAgent(store, check);
    const environmentId = (await listedThreads(bb, [agent.threadId])).get(agent.threadId)?.environmentId ?? null;
    if (environmentId === null) throw new Error("the agent's thread has no environment to review");
    const [execution, { defaultBranch }] = await Promise.all([
      reviewerExecution(bb, { named: check.reviewer, issueId: check.issueId, agentId: agent.id }, { named: check.verifier, manager: await threadExecution(bb, coordinator.workThreadId), theirs: [agent.execution], routing: { environmentId } }),
      bb.sdk.environments.get({ environmentId }),
    ]);
    if ("none" in execution) return execution;
    const issue = checkedIssue(store, check.coordinatorId, check.issueId);
    return {
      role: { kind: "reviewer", coordinatorId: coordinator.id, issueId: issue.id, checkId: check.id } as const,
      coordinator,
      parentThreadId: agent.threadId,
      title: `Review ${issue.id}: ${issue.title}`,
      environment: { type: "reuse", environmentId } as const,
      execution,
      prompt: reviewerBrief({ ...issue, doneCriteria: check.criteria }, { ...check.subject, defaultBranch }, scopeOf(store, check), memory.of(check.coordinatorId).read(CREW_FILE).text),
    };
  }

  function givenScope(checkId: CheckId, reviewerThreadId: string): boolean {
    const review = store.check(checkId)?.review;
    return review?.state !== "running" || review.reviewerThreadId !== reviewerThreadId || review.scoped;
  }

  async function rescoped(check: HandoffCheck, reviewerThreadId: string, scope: Extract<Scope, { kind: "after" }>): Promise<Received> {
    const agent = handingAgent(store, check);
    const environmentId = (await listedThreads(bb, [agent.threadId])).get(agent.threadId)?.environmentId ?? null;
    const defaultBranch = environmentId === null ? null : (await bb.sdk.environments.get({ environmentId })).defaultBranch;
    if (!store.rescopeReview(check.id, reviewerThreadId)) return "not-running";
    const parts = scopeParts({ ...check.subject, defaultBranch }, scope).join("\n\n");
    return { refused: `your first message, written before later rounds were reviewed by their change alone, asked for the whole diff, and this is a later round. Review this instead:\n\n${parts}` };
  }

  return {
    async start(check: HandoffCheck): Promise<void> {
      try {
        const request = await requestFor(check);
        if ("none" in request) return void (await miss(check, { state: "queued" }, request.none));
        await spawner.checker(request);
      } catch (error) {
        await miss(check, { state: "queued" }, `bb did not start a reviewer: ${messageOf(error)}`);
      }
    },

    async follow(check: HandoffCheck): Promise<void> {
      const { review } = check;
      if (review.state !== "running") return;
      const { reviewerThreadId } = review;
      const from = { state: "running", reviewerThreadId } as const;
      const thread = (await listedThreads(bb, [reviewerThreadId])).get(reviewerThreadId) ?? null;
      if (thread === null) return miss(check, from, "its reviewer thread was archived or deleted before it reported");
      if (!isRunning(thread)) return miss(check, from, "its reviewer ended its turn without reporting");
      const watched = await watchHidden(bb, thread, "reviewer", [], now());
      if (watched.kind === "ended") await miss(check, from, watched.reason);
    },

    reported(checkId: CheckId, reviewerThreadId: string, input: ReviewInput): Promise<Received | Busy> {
      const check = store.check(checkId);
      if (check?.subject.kind !== "handoff") throw new Error(`The check ${checkId} of a done handoff is missing.`);
      const { subject } = check;
      return turns.run(check.coordinatorId, check.issueId, async () => {
        const scope = scopeOf(store, { ...check, subject });
        if (scope.kind === "after" && !givenScope(checkId, reviewerThreadId)) return rescoped({ ...check, subject }, reviewerThreadId, scope);
        const report = reportOf(input, scope);
        if (typeof report === "string") return { refused: report };
        const ran = await threadExecution(bb, reviewerThreadId);
        if (ran === null) throw new Error(`bb has no model on record for ${reviewerThreadId}.`);
        return store.receiveReview(checkId, reviewerThreadId, report, { providerId: ran.providerId, model: ran.model }, now()) ? "recorded" : "not-running";
      });
    },
  };
}

async function reviewerExecution(
  bb: CatalogBb,
  { named, issueId, agentId }: { named: Execution | null; issueId: IssueId; agentId: AgentId },
  choice: VerifierChoice,
): Promise<Execution | { none: string }> {
  if (named !== null) {
    const resolved = await resolvedExecution(bb, choice.routing, named);
    return "refused" in resolved ? { none: `bb can't run the ${named.providerId} ${named.model} named on ${issueId} as its reviewer in ${agentId}'s environment: ${resolved.refused.replace(/\.$/, "")}` } : resolved;
  }
  const verifier = await verifierExecution(bb, choice);
  const reviewer = await verifierExecution(bb, { ...choice, named: null, theirs: [verifier, ...choice.theirs] });
  return choice.theirs.some((their) => sameModel(their, reviewer)) ? { none: `no independent reviewer model: bb can run none there but ${agentId}'s own` } : reviewer;
}

function reportOf({ findings, earlier }: ReviewInput, scope: Scope): ReviewReport | string {
  const blocking = scope.kind === "after" ? scope.blocking : [];
  if (scope.kind === "first" && findings.some(({ origin }) => origin === "missed")) return `no earlier round qualifies as the review base, so none reviewed any of this code: mark every finding new.`;
  const refused = numbersRefusal(
    earlier.map(({ finding }) => finding),
    blocking.length,
    { verb: "answer", each: "earlier blocking finding", all: "earlier blocking findings" },
  );
  if (refused !== null) return `${refused} ${scopeText(scope)}`;
  const answered = blocking.map((finding, i) => ({ finding, answer: answerTo(earlier, i + 1) }));
  const carried = answered.filter(({ answer }) => !answer.fixed).map(({ finding }) => unfixed(finding));
  return { findings: [...carried, ...findings], earlier: answered.map(({ answer }) => answer) };
}

function scopeText(scope: Scope): string {
  if (scope.kind === "first") return "No earlier round qualifies as the review base: this review covers the whole diff, with nothing earlier to answer.";
  const blocking = scope.blocking.length === 0 ? "None of its findings failed its verdict." : `Its blocking findings, by number:\n\n${numberedText(scope.blocking)}`;
  return `This review covers only the change since round ${scope.round}, the last round reviewed, at \`${scope.base.subject.headSha}\`. ${blocking}`;
}

function answerTo(earlier: ReviewInput["earlier"], number: number): ReviewReport["earlier"][number] {
  const answer = earlier.find(({ finding }) => finding === number);
  if (answer === undefined) throw new Error(`Earlier blocking finding ${number} has no answer.`);
  return { fixed: answer.fixed, note: answer.note };
}
