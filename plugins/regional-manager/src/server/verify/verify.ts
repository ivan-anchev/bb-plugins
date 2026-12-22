import type { BbPluginApi, PluginLogger } from "@get-bb/plugin-sdk";
import { messageOf } from "../../error-text.ts";
import { branchOf, type Agent, type AgentCheckout, type EndedHow } from "../../model/agent/agent.ts";
import { sameModel, type Execution } from "../../model/agent/execution.ts";
import { currencyOf, type Currency, type GivenHandoff, type Handoff } from "../../model/agent/handoff.ts";
import type { Coordinator } from "../../contract.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { checkedAgents, repeatedCheck, type Check, type Repeated, type CheckId, type HandoffCheck } from "../../model/verdict/check.ts";
import { isReviewing, reviewPending } from "../../model/verdict/review.ts";
import type { Checkout, CheckoutRead } from "../../model/verdict/checkout.ts";
import { ciOf, type CiVerdict } from "../../model/verdict/pr.ts";
import { capQuestionsOf, countedFailures, mayGoBack } from "../../model/verdict/rounds/cap.ts";
import { isSettled, judge, type Verdict, type VerifierFinding } from "../../model/verdict/verdict.ts";
import { environmentGone, type EnvironmentsBb } from "../agents/environments.ts";
import { handingAgent } from "../agents/handing-agent.ts";
import { isRunning, latestTurnSeq, listedThreads, stopThreads, threadsById, type TurnsBb } from "../agents/threads.ts";
import type { CatalogBb } from "../execution/catalog.ts";
import { threadExecution, type ThreadExecutionBb } from "../execution/thread-execution.ts";
import type { Inbox } from "../inbox/inbox.ts";
import type { Busy, IssueTurns } from "../issues/issue-turns.ts";
import { quietIssue, unquietText, type GivenTo, type QuietBb } from "../issues/quiet.ts";
import type { Review } from "../review/review.ts";
import type { Spawner, CheckerRequest } from "../spawn.ts";
import type { ReceivedVerdict, Settlement } from "../store/issue/checks-store.ts";
import type { Store } from "../store/store.ts";
import { CREW_FILE, type MemoryRoot } from "../memory/memory-files.ts";
import { finalCheckerRequest, judgedTree, type FinalVerifierBb } from "./final-check/final-verifier.ts";
import { findingsMessage } from "./findings.ts";
import { refusalOf } from "./send-refusal.ts";
import type { AsksBb } from "../hidden/asks.ts";
import { watchHidden, type ActivityBb } from "../hidden/watch.ts";
import { verifierExecution } from "./verifier-model.ts";
import { checkedIssue, earlierDefectsOf, scopeOf } from "../review/checker-brief.ts";
import { finalCheckBrief, verifierBrief } from "./verifier-brief.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type ThreadRow = Awaited<ReturnType<Threads["list"]>>[number];

type ListedThread = Pick<
  ThreadRow,
  "id" | "providerId" | "environmentId" | "environmentBranchName" | "environmentHostId" | "status" | "hasPendingInteraction" | "createdAt" | "archivedAt" | "deletedAt"
>;

type VerifyBb = CatalogBb &
  TurnsBb &
  ThreadExecutionBb &
  EnvironmentsBb &
  FinalVerifierBb &
  QuietBb &
  AsksBb &
  ActivityBb & {
    log: Pick<PluginLogger, "warn">;
    sdk: {
      threads: {
        list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<ListedThread[]>;
        send(args: Parameters<Threads["send"]>[0]): Promise<unknown>;
      };
    };
  };

type Deps = {
  bb: VerifyBb;
  store: Pick<
    Store,
    | "check"
    | "handoff"
    | "latestHandoff"
    | "agent"
    | "agents"
    | "issue"
    | "coordinator"
    | "issueThreads"
    | "roleOfThread"
    | "recordCheckout"
    | "recordExecution"
    | "openChecks"
    | "markNudged"
    | "recordDeclined"
    | "receiveVerdict"
    | "claimFixRound"
    | "unsettledChecks"
    | "prOfBranch"
    | "record"
    | "decisions"
    | "issueDecisions"
    | "finalChecks"
  >;
  spawner: Pick<Spawner, "checker">;
  review: Pick<Review, "start" | "follow">;
  memory: MemoryRoot;
  inbox: Pick<Inbox, "handoff" | "giveUpCheck" | "settleCheck">;
  turns: IssueTurns;
  now(): number;
};

export type VerifierReport = Pick<ReceivedVerdict, "criteria" | "findings" | "blocking" | "triage" | "attachments">;

type Received = "recorded" | "not-running" | { unread: string };

type Handing = { handoff: GivenHandoff; checkout: CheckoutRead; seen: AgentCheckout | null; environmentBranchName: string | null; execution: Execution | null };

type Returned = Extract<Verdict, { state: "returned" }>;
type Running = Extract<Verdict, { state: "running" }>;

type Step = { kind: "send"; ci: CiVerdict } | { kind: "waits" } | Exclude<Settlement, { kind: "sent-back" }>;

type Settler = "verdict-tool" | "look";

const FINAL_SETTLED: Settlement = { kind: "checked", refused: null, ci: { kind: "none" } };

const CI_UNFINISHED: CiVerdict = { kind: "not-checked", reason: "CI hadn't finished when the verdict failed" };

const MAX_AUTO_FIX_ROUNDS = 1;

const NUDGE =
  "Your turn ended and no verdict was recorded, so nobody has your verdict. Finish checking each done-criterion and call issue_verdict; if it was refused for what you passed, correct that and call it again. It is the only way your verdict reaches anyone.";

export type Verify = ReturnType<typeof createVerify>;

export function createVerify({ bb, store, spawner, review, memory, inbox, turns, now }: Deps) {
  const crewRulesOf = (coordinatorId: CoordinatorId) => memory.of(coordinatorId).read(CREW_FILE).text;

  const agentOf = (check: HandoffCheck): Agent & { threadId: string } => handingAgent(store, check);

  function managerThreadOf(coordinatorId: CoordinatorId): string {
    const coordinator = store.coordinator(coordinatorId);
    if (coordinator === null) throw new Error(`The regional manager ${coordinatorId} is missing.`);
    return coordinator.workThreadId;
  }

  function checkOf(checkId: CheckId): Check {
    const check = store.check(checkId);
    if (check === null) throw new Error(`The check ${checkId} is missing.`);
    return check;
  }

  async function requestFor(checkId: CheckId): Promise<CheckerRequest | null> {
    const check = store.check(checkId);
    if (check?.verdict.state !== "queued" || isReviewing(check.review)) return null;
    const coordinator = store.coordinator(check.coordinatorId);
    const issue = store.issue(check.coordinatorId, check.issueId);
    if (coordinator === null || issue === null) throw new Error(`The issue ${check.issueId} of ${check.coordinatorId} or its regional manager is missing.`);
    const { subject } = check;
    switch (subject.kind) {
      case "handoff":
        return handoffRequest({ ...check, subject }, coordinator, check.verdict.checkout);
      case "final": {
        const theirs = checkedAgents(check, store.agents(check.coordinatorId)).map(({ execution }) => execution);
        const final = { ...check, subject };
        const prompt = (): string => {
          const current = store.issue(check.coordinatorId, check.issueId);
          if (current === null) throw new Error(`The issue ${check.issueId} of ${check.coordinatorId} is missing.`);
          return finalCheckBrief({ ...current, decisions: store.issueDecisions(check.coordinatorId, check.issueId) }, final, earlierDefectsOf(store, check), crewRulesOf(check.coordinatorId));
        };
        return finalCheckerRequest(bb, { check: final, coordinator, issue, theirs, prompt });
      }
      default:
        return subject satisfies never;
    }
  }

  async function handoffRequest(check: HandoffCheck, coordinator: Coordinator, checkout: Checkout | null): Promise<CheckerRequest | null> {
    const agent = agentOf(check);
    if (checkout === null) throw new Error(`The check ${check.id} of ${check.issueId} has no checkout to verify.`);
    const thread = (await listedThreads(bb, [agent.threadId])).get(agent.threadId);
    if (thread === undefined) throw new Error("the agent's thread was archived or deleted");
    if (isRunning(thread)) return null;
    if (thread.environmentId === null) throw new Error("the agent's thread has no environment to check");
    const execution = await verifierExecution(bb, {
      named: check.verifier,
      manager: await threadExecution(bb, coordinator.workThreadId),
      theirs: [agent.execution],
      routing: { environmentId: thread.environmentId },
    });
    const issue = checkedIssue(store, coordinator.id, check.issueId);
    return {
      role: { kind: "verifier", coordinatorId: coordinator.id, issueId: issue.id, checkId: check.id },
      coordinator,
      parentThreadId: agent.threadId,
      title: `Verify ${issue.id}: ${issue.title}`,
      environment: { type: "reuse", environmentId: thread.environmentId },
      execution,
      prompt: verifierBrief(issue, check, checkout, scopeOf(store, check), earlierDefectsOf(store, check), crewRulesOf(coordinator.id)),
    };
  }

  async function startInTurn(check: Check): Promise<void> {
    const { id } = check;
    if (await agentHolds(check)) return;
    if (!(await quietFor(check, { kind: "thread", threadId: null }, "no verifier starts there yet"))) return;
    try {
      const request = await requestFor(id);
      if (request === null) return;
      await spawner.checker(request);
    } catch (error) {
      inbox.giveUpCheck(id, { state: "queued" }, { verifierThreadId: null, reason: `bb did not start a verifier: ${messageOf(error)}` }, now());
    }
  }

  async function followInTurn(checkId: CheckId): Promise<void> {
    const { verdict, coordinatorId } = checkOf(checkId);
    if (verdict.state !== "running") return;
    const { verifierThreadId } = verdict;
    const from = { state: "running", verifierThreadId } as const;
    const giveUp = (reason: string) => inbox.giveUpCheck(checkId, from, { verifierThreadId, reason }, now());
    const thread = (await listedThreads(bb, [verifierThreadId])).get(verifierThreadId) ?? null;
    if (thread === null) return void giveUp("its verifier thread was archived or deleted before it returned a verdict");
    if (isRunning(thread)) return watchRunning(checkId, verdict, thread, giveUp);
    const destroyed = thread.environmentId !== null && (await environmentGone(bb, thread.environmentId));
    if (destroyed) return void giveUp("its environment was removed (a sandbox removed or reaped) before its verifier returned a verdict");
    if (verdict.nudged) return void giveUp("its verifier stopped without a verdict twice, the second time after a reminder");
    const check = checkOf(checkId);
    if (await agentHolds(check)) return;
    if (!(await quietFor(check, { kind: "thread", threadId: verifierThreadId }, "its verifier isn't reminded yet"))) return;
    const managerThreadId = managerThreadOf(coordinatorId);
    if (!store.markNudged(checkId, verifierThreadId, true)) return;
    try {
      await bb.sdk.threads.send({ threadId: thread.id, senderThreadId: managerThreadId, mode: "queue-if-active", input: [{ type: "text", text: NUDGE, mentions: [] }] });
    } catch (error) {
      bb.log.warn(`Could not remind the verifier ${thread.id} to return its verdict: ${messageOf(error)}`);
    }
  }

  async function watchRunning(checkId: CheckId, verdict: Running, thread: ListedThread, giveUp: (reason: string) => void): Promise<void> {
    const end = async (reason: string) => {
      giveUp(reason);
      const { unstopped } = await stopThreads(bb, [thread.id]);
      for (const { why } of unstopped) bb.log.warn(`The verifier ${thread.id} of check ${checkId}, which ended, ${why}; nothing waits on it.`);
    };
    const watched = await watchHidden(bb, thread, "verifier", verdict.declined, now());
    if (watched.kind === "ended") return end(watched.reason);
    if (watched.declined.length > 0) store.recordDeclined(checkId, thread.id, watched.declined);
  }

  async function quietFor({ coordinatorId, issueId }: Check, to: GivenTo, waits: string): Promise<boolean> {
    const quieted = await quietIssue(bb, store, coordinatorId, issueId, to);
    if (quieted.kind !== "quiet") bb.log.warn(`On ${issueId}: ${unquietText(quieted)}, so ${waits}; the next tick tries again.`);
    return quieted.kind === "quiet";
  }

  async function agentHolds(check: Check): Promise<boolean> {
    const { subject } = check;
    switch (subject.kind) {
      case "handoff": {
        const handing = { ...check, subject };
        const { threadId } = agentOf(handing);
        const thread = (await listedThreads(bb, [threadId])).get(threadId);
        if (thread === undefined) return false;
        return isRunning(thread) || currencyOf(handoffOf(handing), await latestTurnSeq(bb, threadId)) === "unjudged";
      }
      case "final":
        return false;
      default:
        return subject satisfies never;
    }
  }

  function handoffOf({ id, subject }: HandoffCheck): Handoff {
    const handed = store.handoff(subject.handoffId);
    if (handed === null) throw new Error(`The handoff of check ${id} is missing.`);
    return handed.handoff;
  }

  function unsettledOf(check: HandoffCheck): { check: HandoffCheck; handoff: Handoff; agent: Agent & { threadId: string }; verdict: Returned } | null {
    const now = store.check(check.id);
    if (now?.verdict.state !== "returned" || isSettled(now.verdict)) return null;
    return { check, handoff: handoffOf(check), agent: agentOf(check), verdict: now.verdict };
  }

  function stepOf({ check, agent, verdict }: NonNullable<ReturnType<typeof unsettledOf>>, currency: Currency, thread: ListedThread | null): { step: Step; merged: number | null } {
    const { subject } = check;
    const branch = branchOf(agent, thread);
    const status = branch === null ? null : store.prOfBranch(check.coordinatorId, branch);
    const merged = status?.snapshot?.state === "merged" ? status.snapshot.number : null;
    if (verdict.settlement.kind === "sending-back") return { step: { kind: "maybe-sent-back" }, merged };
    const ci = ciOf({ id: subject.handoffId, headSha: subject.headSha, prUrl: subject.prUrl }, status);
    const judged = judge(verdict, ci);
    if (judged === "waiting-for-ci") return { step: { kind: "waiting-for-ci" }, merged };
    if (judged === "fail" && currency === "unjudged") return { step: { kind: "waits" }, merged };
    const settledCi = ci.kind === "waiting" ? CI_UNFINISHED : ci;
    const send = judged === "fail" && merged === null && currency !== "ended" && agent.ended === null && agent.fixRounds < MAX_AUTO_FIX_ROUNDS && capAllowsSending(check);
    return { step: send ? { kind: "send", ci: settledCi } : { kind: "checked", refused: null, ci: settledCi }, merged };
  }

  function capAllowsSending({ coordinatorId, issueId }: HandoffCheck): boolean {
    const failed = countedFailures(store.record(coordinatorId, issueId)).length;
    return mayGoBack(failed + 1, capQuestionsOf(store.decisions(coordinatorId), issueId));
  }

  async function settleInTurn(checkId: CheckId, by: Settler): Promise<void> {
    const check = checkOf(checkId);
    const { subject } = check;
    switch (subject.kind) {
      case "handoff":
        return settleHandoffInTurn({ ...check, subject }, by);
      case "final":
        return void inbox.settleCheck(checkId, FINAL_SETTLED, null);
      default:
        return subject satisfies never;
    }
  }

  async function settleHandoffInTurn(check: HandoffCheck, by: Settler): Promise<void> {
    const first = await stepNow(check);
    if (first === null || first.step.kind === "waits") return;
    if (first.step.kind !== "send") return inbox.settleCheck(check.id, first.step, first.merged);
    if (by === "verdict-tool") return;
    if (!(await quietFor(check, { kind: "thread", threadId: first.unsettled.agent.threadId }, "its findings wait"))) return;
    const now = await stepNow(check);
    if (now === null || now.step.kind === "waits") return;
    if (now.step.kind !== "send") return inbox.settleCheck(check.id, now.step, now.merged);
    store.claimFixRound(check.id, now.step.ci);
    inbox.settleCheck(check.id, await sendBack(now.unsettled.agent, now.unsettled.check, now.unsettled.verdict, now.step.ci), now.merged);
  }

  async function stepNow(check: HandoffCheck): Promise<{ unsettled: NonNullable<ReturnType<typeof unsettledOf>>; step: Step; merged: number | null } | null> {
    const agent = unsettledOf(check)?.agent;
    if (agent === undefined) return null;
    const thread = (await threadsById(bb, [agent.threadId])).get(agent.threadId) ?? null;
    const sendable = agent.ended === null && thread !== null && thread.deletedAt === null;
    const latest = sendable ? await latestTurnSeq(bb, agent.threadId) : null;
    const unsettled = unsettledOf(check);
    if (unsettled === null) return null;
    return { unsettled, ...stepOf(unsettled, sendable ? currencyOf(unsettled.handoff, latest) : "ended", thread) };
  }

  async function sendBack(agent: Agent & { threadId: string }, { review }: HandoffCheck, verdict: Returned, ci: CiVerdict): Promise<Settlement> {
    try {
      await bb.sdk.threads.send({
        threadId: agent.threadId,
        senderThreadId: verdict.verifierThreadId,
        mode: "queue-if-active",
        input: [{ type: "text", text: findingsMessage(review, verdict, ci), mentions: [] }],
      });
      return { kind: "sent-back" };
    } catch (error) {
      bb.log.warn(`Could not send the verifier's findings to ${agent.id} (${agent.threadId}), so its regional manager decides: ${messageOf(error)}`);
      const refused = refusalOf(error);
      return refused === null ? { kind: "maybe-sent-back" } : { kind: "checked", refused, ci };
    }
  }

  async function judgedOf({ subject, verdict, id }: Check & { verdict: Running }): Promise<{ headSha: string; checkout: Checkout } | { unread: string }> {
    switch (subject.kind) {
      case "handoff":
        if (verdict.checkout === null) throw new Error(`The check ${id} has no checkout to judge.`);
        return { headSha: subject.headSha, checkout: verdict.checkout };
      case "final": {
        const read = await judgedTree(bb, verdict.verifierThreadId);
        return read.kind === "read" ? { headSha: read.checkout.headSha, checkout: read.checkout } : { unread: read.reason };
      }
      default:
        return subject satisfies never;
    }
  }

  async function reviewInTurn(check: HandoffCheck): Promise<void> {
    if (check.review.state === "running") await review.follow(check);
    else if (!(await agentHolds(check)) && (await quietFor(check, { kind: "thread", threadId: null }, "no reviewer starts there yet"))) await review.start(check);
    const now = checkOf(check.id);
    if (now.verdict.state === "queued" && !isReviewing(now.review)) await startInTurn(now);
  }

  async function tend(checkId: CheckId): Promise<void> {
    const check = checkOf(checkId);
    const { subject } = check;
    if (reviewPending(check) && subject.kind === "handoff") return reviewInTurn({ ...check, subject });
    if (check.verdict.state === "queued") return startInTurn(check);
    if (check.verdict.state === "running") return followInTurn(checkId);
    return settleInTurn(checkId, "look");
  }

  const tended = (): Check[] => [...store.openChecks(), ...store.unsettledChecks().map(checkOf)];

  async function tendIssue(coordinatorId: CoordinatorId, issueId: IssueId): Promise<void> {
    for (const { id } of tended().filter((check) => check.coordinatorId === coordinatorId && check.issueId === issueId)) await tend(id);
  }

  return {
    handoff: ({ handoff, checkout, seen, environmentBranchName, execution }: Handing): Promise<{ check: Check | null } | { ended: EndedHow } | { repeats: Repeated } | Busy> =>
      turns.run(handoff.coordinatorId, handoff.issueId, async () => {
        const agent = store.agent(handoff.coordinatorId, handoff.agentId);
        if (agent === null) throw new Error(`The agent ${handoff.agentId} of ${handoff.coordinatorId} is missing.`);
        if (agent.ended !== null) return { ended: agent.ended.how };
        const repeats = repeatedCheck(store.latestHandoff(agent.coordinatorId, agent.id), handoff, checkout);
        if (repeats !== null) return { repeats };
        if (seen !== null) store.recordCheckout(agent.coordinatorId, agent.id, seen);
        if (execution !== null) store.recordExecution(agent.coordinatorId, agent.id, execution);
        return { check: inbox.handoff(handoff, checkout, branchOf({ checkout: seen ?? agent.checkout }, { environmentBranchName })) };
      }),

    returned(checkId: CheckId, verifierThreadId: string, report: VerifierReport): Promise<Received | Busy> {
      const { coordinatorId, issueId } = checkOf(checkId);
      return turns.run(coordinatorId, issueId, async () => {
        const check = checkOf(checkId);
        if (check.verdict.state !== "running" || check.verdict.verifierThreadId !== verifierThreadId) return "not-running";
        const judged = await judgedOf({ ...check, verdict: check.verdict });
        if ("unread" in judged) {
          const reason = `bb's git plugin couldn't read the verifier's worktree as it returned its verdict (${judged.unread})`;
          return inbox.giveUpCheck(checkId, { state: "running", verifierThreadId }, { verifierThreadId, reason }, now()) ? judged : "not-running";
        }
        const ran = await threadExecution(bb, verifierThreadId);
        if (ran === null) throw new Error(`bb has no model on record for ${verifierThreadId}.`);
        const model = { providerId: ran.providerId, model: ran.model };
        const onTheirs = checkedAgents(check, store.agents(coordinatorId)).some(({ execution }) => sameModel(model, execution));
        const findings = [...check.verdict.declined.map(declinedFinding), ...report.findings];
        if (!store.receiveVerdict(checkId, { state: "returned", verifierThreadId, ...judged, ...report, findings, model, sameModel: onTheirs }, now())) return "not-running";
        await settleInTurn(checkId, "verdict-tool").catch((error: unknown) => bb.log.warn(`Could not settle the verdict of check ${checkId} yet; the next tick tries again: ${messageOf(error)}`));
        return "recorded";
      });
    },

    startInTurn,

    async lookAgain(coordinatorId: CoordinatorId, issueId: IssueId): Promise<void> {
      if (!tended().some((check) => check.coordinatorId === coordinatorId && check.issueId === issueId)) return;
      await turns.run(coordinatorId, issueId, () => tendIssue(coordinatorId, issueId));
    },

    async reconcile(): Promise<void> {
      const issues = new Map(tended().map(({ coordinatorId, issueId }) => [`${coordinatorId}/${issueId}`, { coordinatorId, issueId }]));
      for (const { coordinatorId, issueId } of issues.values()) {
        turns
          .runIfFree(coordinatorId, issueId, () => tendIssue(coordinatorId, issueId))
          .catch((error: unknown) => bb.log.warn(`Could not reconcile the verifiers of ${issueId}; the next tick tries again: ${messageOf(error)}`));
      }
    },
  };
}

const declinedFinding = (asked: string): VerifierFinding => ({
  severity: "nit",
  title: "The verifier asked a person something, and the plugin declined it",
  detail: `The verifier asked a person "${asked}"; nobody answers a verifier, so the plugin declined it, and the verifier went on without it.`,
});
