// The end of an agent's turn, judged once: does its done handoff of a commit still stand? bb's git
// plugin reads the agent's environment right as the turn ends, while the agent is awake anyway
// (git-status.ts says why never at any other time), and the answer is stored on the handoff
// (standsThrough), so every reader after it (the board, crew_catch_up, the fix round, a stop) reads
// a stored fact and never bb's git plugin. A turn that left the commit on a clean tree changes
// nothing anyone sees, and tells the manager only the answer to an errand it sent. One that changed
// it voids the handoff, drops a check still to start or still running on it, and tells the manager.
//
// Three moments judge: the agent's thread going idle (here); the agent ending, by a stop or a
// handover (agents.ts, before it reads the handoff it leaves); and the tick, for an idle missed
// while the plugin wasn't listening (reconcile). Each runs in the issue's turn.
import type { PluginLogger } from "@get-bb/plugin-sdk";
import { z } from "zod";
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

/** The part of bb that lists the turns requested of a thread after a sequence, each with its sequence, the thread that sent it and the plugin that did; and this plugin's id. */
type RequestsBb = {
  pluginId: string;
  sdk: { threads: { events: { list(args: { threadId: string; types: ["client/turn/requested"]; afterSeq: string; order: "asc" }): Promise<readonly { seq: number; data: unknown }[]> } } };
};

/** The parts of bb a judgment reads: the thread's latest turn, its status and environment, bb's git plugin's read of that environment, and who asked for its turns. */
export type JudgeBb = TurnsBb & GitStatusBb & ListBb<JudgedThread> & RequestsBb;

type JudgeDeps = { bb: JudgeBb; store: Pick<Store, "latestHandoff" | "coordinator">; inbox: Pick<Inbox, "standThrough" | "voidHandoff"> };

/**
 * What the manager hears of the judged turn's end: the agent's answer to an errand it asked for,
 * which `answer` reads only once it is to be told; and, when `tellsVoid`, a void with why. why a
 * stop or a handover tells no void: the end of the agent announces it, as returned to Todo, or the
 * agent's idle does, as ended without a handoff.
 */
type Telling = { answer(): Promise<string | null>; tellsVoid: boolean };

/**
 * What the end of an agent's latest turn left of its latest handoff (`currency`, null: it made
 * none), and whether this judgment told the manager of it; with the latest turn read, which a stop
 * or a handover passes on to leftBy.
 */
type TurnEnd = { currency: Currency | null; told: boolean; latestTurnSeq: number | null };

/**
 * Call in the agent's issue's turn. Judges the agent's latest turn when it ended after the last one
 * its latest handoff was judged to stand through; else only reads where the handoff stands.
 * why the turn first, then the thread, then the tree: a turn that starts after the turn read is not
 * the one judged, and is judged at its own end; one still running reads as unjudged, and nothing is
 * written; a change made after the status read is seen by the tree read, which only voids.
 */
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

/** A judged turn: the agent's latest (`latestTurn`), the handoff it judges, and the last turn that handoff was judged to stand through (`since`). */
type Judged = { handed: Handed; since: number; latestTurn: number };

/**
 * Records what the judged turn left of the handoff (`end`, handoff.ts turnEndOf), telling the
 * manager what `telling` says. why a void owed to findings that went back is written first, and
 * the code decides only once the store found that check accepted: the accept may land while the
 * environment was read, and only the write can see it.
 */
async function recordedEnd({ bb, store, inbox }: JudgeDeps, agent: Agent & { threadId: string }, { handed, since, latestTurn }: Judged, end: ReturnType<typeof turnEndOf>, telling: Telling): Promise<TurnEnd> {
  const on = { issueId: agent.issueId, agentId: agent.id };
  let answered: Promise<string | null> | null = null;
  const answer = (): Promise<string | null> => (answered ??= telling.answer());
  const told = async (voided: string) => (telling.tellsVoid ? { kind: "idle-without-handoff" as const, ...on, lastAnswer: await answer(), voided } : null);
  const ended: TurnEnd = { currency: "ended", told: telling.tellsVoid, latestTurnSeq: latestTurn };

  /** Records what the turn left, as its code alone decides it. */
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
  // why its code decides: the manager accepted the check whose findings went back while this turn's end was judged, so nothing is owed.
  return await byCode(end.byCode);
}

/** The agent's environment as bb's git plugin reads it now; unread when bb no longer lists its thread or it has none. */
async function treeOf(bb: GitStatusBb, thread: JudgedThread | undefined): Promise<CheckoutRead> {
  if (thread === undefined || thread.environmentId === null) return { kind: "unread", reason: "bb lists no environment of its thread" };
  return checkoutReadOf(await gitStatusOf(bb, thread.environmentId));
}

/** What a judgment reads of a turn request: the thread that sent it (null: none, as a person or a spawn), and the plugin that sent it (absent or null: none). */
const requestSchema = z.object({ senderThreadId: z.string().nullable(), originPluginId: z.string().nullable().optional() });

/**
 * Whether the regional manager's agent_message asked for the agent's latest turn (`latestTurn`),
 * of those since the last one its handoff was judged through (`since`): it requested that turn, the
 * last request before the turn started, or it steered the turn once started, any request after.
 * bb records each message it takes as a turn requested of the agent's thread, with the thread that
 * sent it and the plugin that sent it. why both: agent_message is this plugin's message from the
 * manager's thread, while the manager's own `bb thread tell` names no plugin. why only the latest
 * turn: the answer told is that turn's, so an errand whose own end went unjudged, as across a
 * reload, is told only when its turn is the one judged.
 */
async function managerAsked(bb: RequestsBb, store: JudgeDeps["store"], agent: Agent & { threadId: string }, since: number, latestTurn: number): Promise<boolean> {
  const manager = store.coordinator(agent.coordinatorId);
  // why throw: an agent is kept while its regional manager is.
  if (manager === null) throw new Error(`The regional manager ${agent.coordinatorId} is missing.`);
  const requests = await bb.sdk.threads.events.list({ threadId: agent.threadId, types: ["client/turn/requested"], afterSeq: String(since), order: "asc" });
  const fromManager = ({ data }: { data: unknown }): boolean => {
    const request = requestSchema.safeParse(data).data;
    return request?.senderThreadId === manager.workThreadId && request.originPluginId === bb.pluginId;
  };
  const requested = requests.filter(({ seq }) => seq < latestTurn).at(-1);
  return (requested !== undefined && fromManager(requested)) || requests.some((request) => request.seq > latestTurn && fromManager(request));
}

/** The parts of bb the watch uses, down to the fields it reads. */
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

/**
 * Judges each agent's turn as it ends, telling the manager of one that ended with no handoff
 * standing, and returns the tick's pass for the ends it missed. Each handler skips threads another
 * plugin made before it touches SQLite.
 */
export function watchTurnEnds({ bb, store, inbox, verify, turns }: WatchDeps): { reconcile(): Promise<void> } {
  const judge = { bb, store, inbox };

  /**
   * The agent as stored now while it holds its issue with a thread and its latest handoff is a done
   * handoff of a commit that still stands; else null. why only those: no other handoff's end is
   * judged, and an ended one's was told as its idle came.
   */
  function standingHolder({ coordinatorId, id }: Agent): (Agent & { threadId: string }) | null {
    const agent = holding(store, coordinatorId, id);
    const latest = store.latestHandoff(coordinatorId, id)?.handoff ?? null;
    return agent !== null && latest !== null && isJudged(latest) && latest.standsThrough !== null ? agent : null;
  }

  /** Tells the manager the agent's turn ended with no handoff standing, with its last answer. */
  async function toldNoneStands(agent: Agent, answer: () => Promise<string | null>): Promise<void> {
    inbox.record(agent.coordinatorId, { kind: "idle-without-handoff", issueId: agent.issueId, agentId: agent.id, lastAnswer: await answer(), voided: null });
  }

  /**
   * In the issue's turn: judges the end of the turn of an agent that held its issue as it ended, and
   * tells the manager when that left no handoff standing and the judgment told nothing itself, as
   * when a stop that ended the turn judged it first (agents.ts end). why even once the agent ended
   * while this waited for the turn: it held the issue as that turn ended.
   */
  async function judgeAndTell(agent: Agent & { threadId: string }, answer: () => Promise<string | null>): Promise<void> {
    const end = await judgeTurnEnd(judge, agent, { answer, tellsVoid: true });
    if (!end.told && end.currency === "ended") await toldNoneStands(agent, answer);
  }

  /**
   * At once, outside the issue's turn, for an agent whose latest handoff no turn's end judges: tells
   * the manager when no handoff stands, as the agent made none or its latest ended at a turn since.
   * why not wait for the turn: nothing is written but the update, which an operation holding the
   * turn, as a stop that ended this turn, must not delay past its own.
   */
  async function toldUnlessStanding(agent: Agent & { threadId: string }, answer: () => Promise<string | null>): Promise<void> {
    const handed = store.latestHandoff(agent.coordinatorId, agent.id);
    if (handed !== null && currencyOf(handed.handoff, await latestTurnSeq(bb, agent.threadId)) !== "ended") return;
    await toldNoneStands(agent, answer);
  }

  /** Looks at the issue's checks again: a reviewer or verifier waits for a judged turn (verify.ts agentHolds), so the look bb's idle started beside this one may have found it unjudged. */
  const lookAgain = (agent: Agent) =>
    verify.lookAgain(agent.coordinatorId, agent.issueId).catch((error: unknown) => bb.log.warn(`Could not look at the checks of ${agent.issueId} again; the next tick tries again: ${messageOf(error)}`));

  /**
   * The end of the agent's turn bb said went idle: a done handoff of a commit that stands is judged
   * in the issue's turn, waiting for it as a tool does, and its checks looked at again; any other
   * end is told at once (toldUnlessStanding).
   */
  async function onIdle(agent: Agent & { threadId: string }, lastAssistantText: string | null): Promise<void> {
    const answer = async () => lastAssistantText;
    try {
      if (standingHolder(agent) === null) return await toldUnlessStanding(agent, answer);
      const judged = await turns.run(agent.coordinatorId, agent.issueId, async () => {
        await judgeAndTell(agent, answer);
        return "judged" as const;
      });
      // why nothing more on Busy: the tick's pass judges it once the issue's turn is free.
      if (judged !== "judged") return;
    } catch (error) {
      // why not record: without the thread's turns the plugin can't tell an ended report from a missing one. The tick judges again.
      bb.log.warn(`Could not judge the end of ${agent.id}'s turn (${agent.threadId}); the next tick tries again: ${messageOf(error)}`);
      return;
    }
    await lookAgain(agent);
  }

  // why not wait for it: the judgment takes the issue's turn, which the operation that stopped the
  // thread may still hold, and bb's other handlers needn't wait on it.
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    const agent = holderOfThread(bb.pluginId, store, thread);
    if (agent !== null) void onIdle(agent, lastAssistantText);
  });

  return {
    /**
     * The tick's pass: judges every holder whose latest turn ended after the last one its handoff
     * was judged through, as after an idle missed during a reload. Each in its issue's turn, if
     * free; it reads the thread's last answer only for an end it tells. why it doesn't wait for the
     * judgments: a call bb never answers holds only its own issue.
     */
    async reconcile(): Promise<void> {
      for (const agent of store.coordinators().flatMap(({ id }) => store.agents(id).flatMap((each) => standingHolder(each) ?? []))) {
        const answer = async () => (await bb.sdk.threads.output({ threadId: agent.threadId })).output;
        turns
          .runIfFree(agent.coordinatorId, agent.issueId, async () => {
            const now = standingHolder(agent);
            if (now !== null) await judgeTurnEnd(judge, now, { answer, tellsVoid: true });
            return "judged" as const;
          })
          // why look again after any judgment: the verify step's pass this tick found the issue's turn taken by it.
          .then((judged) => (judged === "judged" ? lookAgain(agent) : undefined))
          .catch((error: unknown) => bb.log.warn(`Could not judge the end of ${agent.id}'s turn; the next tick tries again: ${messageOf(error)}`));
      }
    },
  };
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
