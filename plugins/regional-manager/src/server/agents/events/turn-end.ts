import type { PluginLogger } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { messageOf } from "../../../error-text.ts";
import type { Agent } from "../../../model/agent/agent.ts";
import { currencyOf, isJudged, turnEndOf, type Currency, type Handed, type TurnLeft } from "../../../model/agent/handoff.ts";
import type { CheckoutRead } from "../../../model/verdict/checkout.ts";
import { checkoutReadOf, gitStatusOf, type GitStatusBb } from "../../git-status.ts";
import type { Inbox } from "../../inbox/inbox.ts";
import type { IssueTurns } from "../../issues/issue-turns.ts";
import type { Store } from "../../store/store.ts";
import type { Verify } from "../../verify/verify.ts";
import { isRunning, latestTurnSeq, listedThreads, type ListBb, type TurnsBb } from "../threads.ts";
import { holderOfThread, holding, type ThreadRef } from "./holder.ts";

type JudgedThread = { id: string; environmentId: string | null; status: string; archivedAt: number | null; deletedAt: number | null };

type RequestsBb = {
  pluginId: string;
  sdk: { threads: { events: { list(args: { threadId: string; types: ["client/turn/requested"]; afterSeq: string; order: "asc" }): Promise<readonly { seq: number; data: unknown }[]> } } };
};

export type JudgeBb = TurnsBb & GitStatusBb & ListBb<JudgedThread> & RequestsBb;

type JudgeDeps = { bb: JudgeBb; store: Pick<Store, "latestHandoff" | "coordinator">; inbox: Pick<Inbox, "standThrough" | "voidHandoff"> };

type Telling = { answer(): Promise<string | null>; tellsVoid: boolean };

type TurnEnd = { currency: Currency | null; told: boolean; latestTurnSeq: number | null };

export async function judgeTurnEnd({ bb, store, inbox }: JudgeDeps, agent: Agent & { threadId: string }, telling: Telling): Promise<TurnEnd> {
  const latestTurn = await latestTurnSeq(bb, agent.threadId);
  const handed = store.latestHandoff(agent.coordinatorId, agent.id);
  const unjudged = { told: false, latestTurnSeq: latestTurn };
  if (handed === null) return { currency: null, ...unjudged };
  const currency = currencyOf(handed.handoff, latestTurn);
  const since = handed.handoff.standsThrough;
  if (currency !== "unjudged" || latestTurn === null || since === null) return { currency, ...unjudged };
  const thread = (await listedThreads(bb, [agent.threadId])).get(agent.threadId);
  if (thread !== undefined && isRunning(thread)) return { currency, ...unjudged };
  const end = turnEndOf(handed, await treeOf(bb, thread));
  return await recordedEnd({ bb, store, inbox }, agent, { handed, since, latestTurn }, end, telling);
}

type Judged = { handed: Handed; since: number; latestTurn: number };

async function recordedEnd({ bb, store, inbox }: JudgeDeps, agent: Agent & { threadId: string }, { handed, since, latestTurn }: Judged, end: ReturnType<typeof turnEndOf>, telling: Telling): Promise<TurnEnd> {
  const on = { issueId: agent.issueId, agentId: agent.id };
  let answered: Promise<string | null> | null = null;
  const answer = (): Promise<string | null> => (answered ??= telling.answer());
  const told = async (voided: string) => (telling.tellsVoid ? { kind: "idle-without-handoff" as const, ...on, lastAnswer: await answer(), voided } : null);
  const ended: TurnEnd = { currency: "ended", told: telling.tellsVoid, latestTurnSeq: latestTurn };

  async function byCode(left: TurnLeft): Promise<TurnEnd> {
    if ("voided" in left) {
      inbox.voidHandoff(handed.handoff, await told(left.voided), null);
      return ended;
    }
    const asked = await managerAsked(bb, store, agent, since, latestTurn);
    inbox.standThrough(handed.handoff, latestTurn, asked ? { kind: "answered", ...on, lastAnswer: await answer() } : null);
    return { currency: "current", told: asked, latestTurnSeq: latestTurn };
  }

  if (!("unlessAccepted" in end)) return await byCode(end);
  if (inbox.voidHandoff(handed.handoff, await told(end.voided), end.unlessAccepted) !== "accepted") return ended;
  return await byCode(end.byCode);
}

async function treeOf(bb: GitStatusBb, thread: JudgedThread | undefined): Promise<CheckoutRead> {
  if (thread === undefined || thread.environmentId === null) return { kind: "unread", reason: "bb lists no environment of its thread" };
  return checkoutReadOf(await gitStatusOf(bb, thread.environmentId));
}

const requestSchema = z.object({ senderThreadId: z.string().nullable(), originPluginId: z.string().nullable().optional() });

async function managerAsked(bb: RequestsBb, store: JudgeDeps["store"], agent: Agent & { threadId: string }, since: number, latestTurn: number): Promise<boolean> {
  const manager = store.coordinator(agent.coordinatorId);
  if (manager === null) throw new Error(`The regional manager ${agent.coordinatorId} is missing.`);
  const requests = await bb.sdk.threads.events.list({ threadId: agent.threadId, types: ["client/turn/requested"], afterSeq: String(since), order: "asc" });
  const fromManager = ({ data }: { data: unknown }): boolean => {
    const request = requestSchema.safeParse(data).data;
    return request?.senderThreadId === manager.workThreadId && request.originPluginId === bb.pluginId;
  };
  const requested = requests.filter(({ seq }) => seq < latestTurn).at(-1);
  return (requested !== undefined && fromManager(requested)) || requests.some((request) => request.seq > latestTurn && fromManager(request));
}

type WatchBb = JudgeBb & {
  pluginId: string;
  log: Pick<PluginLogger, "warn">;
  events: { on(event: "thread.idle", handler: (payload: { thread: ThreadRef; lastAssistantText: string | null }) => void): void };
  sdk: { threads: { output(args: { threadId: string }): Promise<{ output: string | null }> } };
};

type WatchDeps = {
  bb: WatchBb;
  store: JudgeDeps["store"] & Pick<Store, "roleOfThread" | "agent" | "coordinators" | "agents">;
  inbox: JudgeDeps["inbox"] & Pick<Inbox, "record">;
  verify: Pick<Verify, "lookAgain">;
  turns: IssueTurns;
};

export function watchTurnEnds({ bb, store, inbox, verify, turns }: WatchDeps): { reconcile(): Promise<void> } {
  const judge = { bb, store, inbox };

  function standingHolder({ coordinatorId, id }: Agent): (Agent & { threadId: string }) | null {
    const agent = holding(store, coordinatorId, id);
    const latest = store.latestHandoff(coordinatorId, id)?.handoff ?? null;
    return agent !== null && latest !== null && isJudged(latest) && latest.standsThrough !== null ? agent : null;
  }

  async function toldNoneStands(agent: Agent, answer: () => Promise<string | null>): Promise<void> {
    inbox.record(agent.coordinatorId, { kind: "idle-without-handoff", issueId: agent.issueId, agentId: agent.id, lastAnswer: await answer(), voided: null });
  }

  async function judgeAndTell(agent: Agent & { threadId: string }, answer: () => Promise<string | null>): Promise<void> {
    const end = await judgeTurnEnd(judge, agent, { answer, tellsVoid: true });
    if (!end.told && end.currency === "ended") await toldNoneStands(agent, answer);
  }

  async function toldUnlessStanding(agent: Agent & { threadId: string }, answer: () => Promise<string | null>): Promise<void> {
    const handed = store.latestHandoff(agent.coordinatorId, agent.id);
    if (handed !== null && currencyOf(handed.handoff, await latestTurnSeq(bb, agent.threadId)) !== "ended") return;
    await toldNoneStands(agent, answer);
  }

  const lookAgain = (agent: Agent) =>
    verify.lookAgain(agent.coordinatorId, agent.issueId).catch((error: unknown) => bb.log.warn(`Could not look at the checks of ${agent.issueId} again; the next tick tries again: ${messageOf(error)}`));

  async function onIdle(agent: Agent & { threadId: string }, lastAssistantText: string | null): Promise<void> {
    const answer = async () => lastAssistantText;
    try {
      if (standingHolder(agent) === null) return await toldUnlessStanding(agent, answer);
      const judged = await turns.run(agent.coordinatorId, agent.issueId, async () => {
        await judgeAndTell(agent, answer);
        return "judged" as const;
      });
      if (judged !== "judged") return;
    } catch (error) {
      bb.log.warn(`Could not judge the end of ${agent.id}'s turn (${agent.threadId}); the next tick tries again: ${messageOf(error)}`);
      return;
    }
    await lookAgain(agent);
  }

  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    const agent = holderOfThread(bb.pluginId, store, thread);
    if (agent !== null) void onIdle(agent, lastAssistantText);
  });

  return {
    async reconcile(): Promise<void> {
      for (const agent of store.coordinators().flatMap(({ id }) => store.agents(id).flatMap((each) => standingHolder(each) ?? []))) {
        const answer = async () => (await bb.sdk.threads.output({ threadId: agent.threadId })).output;
        turns
          .runIfFree(agent.coordinatorId, agent.issueId, async () => {
            const now = standingHolder(agent);
            if (now !== null) await judgeTurnEnd(judge, now, { answer, tellsVoid: true });
            return "judged" as const;
          })
          .then((judged) => (judged === "judged" ? lookAgain(agent) : undefined))
          .catch((error: unknown) => bb.log.warn(`Could not judge the end of ${agent.id}'s turn; the next tick tries again: ${messageOf(error)}`));
      }
    },
  };
}
