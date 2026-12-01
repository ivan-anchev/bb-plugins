// What a regional manager does to agents: start one on an issue, message one, stop one; and how an
// agent ends, whoever ends it (agent_stop, the user archiving or deleting its thread, the tick
// finding its thread gone). Each action reads the plugin's database and bb, and ends by refreshing
// the board.
import { randomUUID } from "node:crypto";
import type { BbPluginApi, PluginLogger } from "@get-bb/plugin-sdk";
import type { Coordinator } from "../../contract.ts";
import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import {
  cutPlan,
  environmentOf,
  handoverOf,
  holderOf,
  issueBranch,
  moveTo,
  placementOf,
  refOf,
  startsClean,
  type Agent,
  type AgentCheckout,
  type AgentId,
  type Base,
  type EndedHow,
  type Placement,
  type PlacementFacts,
  type Previous,
  type RequestedPlacement,
  type StartFrom,
} from "../../model/agent/agent.ts";
import type { Kind } from "../../model/issue/kind.ts";
import { catalogRouting, sameModel, type Execution, type RequestedExecution } from "../../model/agent/execution.ts";
import { currencyOf, type HandoffId } from "../../model/agent/handoff.ts";
import { briefToStart, type Issue, type IssueId } from "../../model/issue/issue.ts";
import type { Related } from "../../model/issue/relations.ts";
import { acceptedOf, headlineText, keepsPlaceAfterEnd, STATUS_LABELS, type IssueView } from "../../model/issue/status.ts";
import { memoryFileSchema } from "../../model/memory-file.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { PrNumber, PrRead } from "../../model/verdict/pr.ts";
import { capMovesText, capQuestionsOf, mergeAnswer, unansweredCapQuestion } from "../../model/verdict/rounds/cap.ts";
import type { FollowUpOrigin } from "../../model/verdict/rounds/follow-up.ts";
import { resolvedExecution, type CatalogBb } from "../execution/catalog.ts";
import { checkoutReadOf, gitStatusOf, type GitStatusBb } from "../git-status.ts";
import { inheritedFrom, type Inherited, type ThreadExecutionBb } from "../execution/thread-execution.ts";
import type { Inbox } from "../inbox/inbox.ts";
import { readIssue, type FactsBb, type FactsStore } from "../issues/views/issue-facts.ts";
import type { Busy, IssueTurns } from "../issues/issue-turns.ts";
import { didText, quietIssue, recipientsText, unquietText, type QuietBb, type Unquiet, type Withdrawn } from "../issues/quiet.ts";
import { CREW_FILE, type MemoryRoot } from "../memory/memory-files.ts";
import type { Spawner } from "../spawn.ts";
import type { NewAgent } from "../store/issue/agents-store.ts";
import type { Store } from "../store/store.ts";
import type { ForgeRepo } from "../watch/locate.ts";
import type { PrWatch } from "../watch/pr-watch.ts";
import { agentBrief } from "./brief.ts";
import { environmentGone, type EnvironmentsBb } from "./environments.ts";
import { judgeTurnEnd, type JudgeBb } from "./events/turn-end.ts";
import { stopThreads, threadsById, type ListBb } from "./threads.ts";

type Threads = BbPluginApi["sdk"]["threads"];
type EnvironmentArgs = NewThreadRequest["environment"];

/** An agent's or a regional manager's thread as the agents read it. */
type ListedThread = {
  id: string;
  providerId: string;
  status: string;
  environmentId: string | null;
  environmentBranchName: string | null;
  environmentHostId: string | null;
  archivedAt: number | null;
  deletedAt: number | null;
};

/** The parts of bb agent actions use, down to the fields they read. */
type AgentsBb = CatalogBb &
  GitStatusBb &
  ThreadExecutionBb &
  FactsBb &
  JudgeBb &
  EnvironmentsBb &
  QuietBb &
  ListBb<ListedThread> & {
    log: Pick<PluginLogger, "warn">;
    sdk: {
      threads: {
        send(args: Parameters<Threads["send"]>[0]): Promise<{ delivery: "sent" | "queued" }>;
        archive(args: { threadId: string }): Promise<unknown>;
        output(args: { threadId: string }): Promise<{ output: string | null }>;
      };
    };
  };

/** What agent_start asks for: the issue, whether a handover continues the previous agent's work or starts clean, and optionally what the agent runs on and where. */
type StartRequest = { issueId: IssueId; from: StartFrom; execution?: RequestedExecution; placement?: RequestedPlacement };

/** What an agent runs on: the execution named, or (`inherited`) its regional manager's own, with the service tier its spawn carries beside it. */
type RunsOn = { execution: Execution; inherited: Pick<Inherited, "serviceTier"> | null };

/** Where a start spawns the agent: its placement, its environment, where its work starts and what it inherits there. */
type Spot = { placement: Placement; environment: EnvironmentArgs; base: Base; checkout: AgentCheckout };

/** What a start asks of its issue's agents: its kind, `from`, and the placement named, resolved (null: none named). */
type Asked = { kind: Kind; from: StartFrom; placement: Placement | null };

/** A start's proof that the branch is on origin at the head: its pull request or merge request, as its forge has it (`agent`: the one last on the branch). */
type Prove = (agent: Agent, branch: string, head: string) => Promise<PrRead>;

/** A start decided: its issue, what it asked, where it spawns, what it runs on, and the issue's previous agent (null: none). */
type Decided = { issueId: IssueId; asked: Asked; spot: Spot; runsOn: RunsOn; after: AgentId | null };

/**
 * The issue taken over: as it was when the new agent was inserted, with the brief it starts from
 * and what blocked it then, where it spawns, the agent, its ticket, the holder it replaced (null:
 * none) and the regional manager's messages to the issue's agents it took back from bb's queue.
 */
type Taken = { issue: Issue; brief: string; blockedBy: Related[]; spot: Spot; agentId: AgentId; ticket: string; replaced: AgentId | null; withdrawn: Withdrawn[] };

/**
 * What a new agent carries over from the previous one, `from`: `joined`, its environment, made by
 * `placement`, on its branch; `cut`, a new environment of `placement` on a new branch cut from its
 * branch, `via` origin or the local branch, expecting `head` there (null: none known). `pr`: the
 * branch's pull request or merge request while open as last read (null: none known).
 */
export type Carried =
  | { kind: "joined"; from: AgentId; placement: Placement; branch: string | null; pr: PrNumber | null }
  | (Extract<Base, { kind: "cut" }> & { placement: Placement; pr: PrNumber | null });

/**
 * Where a start stands in its issue's succession of agents: `after`, the issue's previous agent (null: the first);
 * `replaced`, the agent it stopped and replaced (null: none held the issue); `withdrawn`, the
 * regional manager's messages to the issue's agents taken back from bb's queue; `carried`, what it
 * carries over from the previous agent (null: a clean start).
 */
type Succession = { after: AgentId | null; replaced: AgentId | null; withdrawn: Withdrawn[]; carried: Carried | null };

/**
 * What a start did: refused before anything changed; started, on `execution` (`inherited`: the
 * regional manager's own), on an issue `blockedBy` these as it started (a dependency informs, never
 * refuses); or inserted and then refused by bb.
 */
export type StartOutcome =
  | { kind: "refused"; reason: string }
  | ({ kind: "started"; agentId: AgentId; threadId: string; execution: Execution; inherited: boolean; blockedBy: Related[] } & Succession)
  | ({ kind: "failed"; agentId: AgentId; error: string } & Succession);

/** What a stop did. An agent ends as stopped only once bb confirms its thread no longer runs; `why` it hasn't: the status bb still reports, or bb's error that left the stop unconfirmed. */
export type StopOutcome = { kind: "stopped"; archived: boolean } | { kind: "already-ended"; how: EndedHow } | { kind: "still-running"; why: string };

/**
 * What a message did: sent or queued by bb; or nothing, as the agent ended or has no thread yet, as
 * its issue is locked at its cap (`capped`, see capRefusal), or as its issue's other threads aren't
 * quiet (see quietIssue).
 */
type MessageOutcome =
  | { kind: "sent" | "queued" }
  | { kind: "capped"; reason: string }
  | { kind: "unbound" }
  | { kind: "already-ended"; how: EndedHow }
  | { kind: "unquiet"; unquiet: Unquiet };

type Deps = {
  bb: AgentsBb;
  store: FactsStore &
    Pick<
      Store,
      "coordinator" | "coordinators" | "issue" | "agent" | "issueThreads" | "roleOfThread" | "markNudged" | "insertAgent" | "replaceAgent" | "record" | "latestHandoff" | "handoff" | "agentTicket" | "removeCoordinator" | "issueDecisions" | "decisions" | "originOf"
    >;
  spawner: Pick<Spawner, "agent">;
  inbox: Pick<Inbox, "endAgent" | "standThrough" | "voidHandoff">;
  memory: MemoryRoot;
  turns: IssueTurns;
  prs: Pick<PrWatch, "readNow" | "forgeOf">;
  /** What bb says about where the regional manager's agents can run, read when agent_start names a placement. */
  placementFacts(id: CoordinatorId): Promise<PlacementFacts>;
  /** Runs after anything that changes a regional manager's board. */
  onChange(id: CoordinatorId): void;
  /** Runs after a regional manager whose thread bb deleted is removed. */
  onRemoved(id: CoordinatorId): void;
};

export type Agents = ReturnType<typeof createAgents>;

const MEMORY_INDEX = memoryFileSchema.parse("MEMORY.md");
const WORKTREE = { kind: "worktree" } as const;
const NO_CHECKOUT: AgentCheckout = { environmentId: null, branch: null, head: null };

export function createAgents({ bb, store, spawner, inbox, memory, turns, prs, placementFacts, onChange, onRemoved }: Deps) {
  /** What judges an agent's latest turn before it ends (turn-end.ts). */
  const judge = { bb, store, inbox };

  /**
   * Judges the agent's latest turn as it ends (turn-end.ts), telling the manager the answer to an
   * errand it asked for, as when that turn's idle went unheard; returns that turn, for leftBy. why
   * no void told: the end of the agent announces it.
   */
  async function judgedBeforeEnd(agent: Agent & { threadId: string }): Promise<number | null> {
    const answer = async () => (await bb.sdk.threads.output({ threadId: agent.threadId })).output;
    return (await judgeTurnEnd(judge, agent, { answer, tellsVoid: false })).latestTurnSeq;
  }

  function coordinatorOf(id: CoordinatorId): Coordinator {
    const coordinator = store.coordinator(id);
    // why throw: a tool resolves the caller's role from a bound thread, so its regional manager is bound.
    if (coordinator === null) throw new Error(`The regional manager ${id} has no thread.`);
    return coordinator;
  }

  async function listed(threadId: string): Promise<ListedThread | null> {
    return (await threadsById(bb, [threadId])).get(threadId) ?? null;
  }

  /**
   * What the agent runs on: the execution named, resolved against bb's catalog where it will run
   * (`where`, in words); else the regional manager's own as it is now, on a handover too. why not
   * leave it to bb: bb gives a child its parent's only while that provider is available and the
   * parent has a turn on record. why never the previous agent's: it may be why that agent is replaced.
   */
  async function executionFor(coordinator: Coordinator, requested: RequestedExecution | undefined, environment: EnvironmentArgs, where: string): Promise<RunsOn | { refused: string }> {
    if (requested === undefined) {
      const own = await inheritedFrom(bb, coordinator.threadId);
      return own === null ? { refused: "bb has no model on record for you yet, so the agent has none to inherit. Name one with execution." } : { execution: own.execution, inherited: { serviceTier: own.serviceTier } };
    }
    const resolved = await resolvedExecution(bb, catalogRouting(environment), requested);
    if ("refused" in resolved) return { refused: `Nothing changed. Where the agent would run (${where}): ${resolved.refused}` };
    return { execution: resolved, inherited: null };
  }

  /**
   * The issue's previous agent: the latest with a branch, its own as its handoffs recorded or as bb
   * lists its thread's environment (agent.ts issueBranch: while an accept stands, the agent whose
   * work was accepted), else the latest with a thread. why not the latest alone: one bb
   * never cut a branch for, as when it refused the base, would hide the work before it. With its
   * environment while bb hasn't destroyed it: the one its handoffs recorded or it inherited, else its
   * thread's, an archived thread's included. Reads bb, never the environment itself.
   */
  async function previousOf(coordinatorId: CoordinatorId, issueId: IssueId): Promise<Omit<Previous, "now" | "pushed"> | null> {
    const own = store.agents(coordinatorId).filter((each): each is Agent & { threadId: string } => each.issueId === issueId && each.threadId !== null);
    const threads = await threadsById(bb, own.map(({ threadId }) => threadId));
    const threadOf = (agent: Agent & { threadId: string }) => threads.get(agent.threadId) ?? null;
    const on = issueBranch(own, threadOf, store.record(coordinatorId, issueId));
    const agent = on?.agent ?? own.at(-1);
    if (agent === undefined) return null;
    const known = agent.checkout.environmentId ?? threadOf(agent)?.environmentId ?? null;
    const environmentId = known !== null && !(await environmentGone(bb, known)) ? known : null;
    return { agent, environmentId, branch: on?.branch ?? null };
  }

  /**
   * The previous agent, and for a move what it decides on, read once: its live environment through
   * bb's git plugin, the branch checked out there and its head together (a suspended sandbox's read
   * fails without waking it, SH5), and, for a cut through origin, that branch's pull request at that
   * head. A continue reads neither: the spawn wakes a sleeping sandbox, and the new agent inherits
   * whatever is there. null: a clean start.
   */
  async function previousFor(coordinatorId: CoordinatorId, issueId: IssueId, { kind, from, placement }: Asked, prove: Prove): Promise<Previous | null> {
    if (startsClean(kind, from)) return null;
    const found = await previousOf(coordinatorId, issueId);
    if (found === null) return null;
    const to = moveTo(placement, found);
    if (to === null) return { ...found, now: null, pushed: null };
    const now = found.environmentId === null ? null : checkoutReadOf(await gitStatusOf(bb, found.environmentId));
    const plan = cutPlan({ ...found, now }, to);
    const proving = "prove" in plan ? plan.prove : null;
    const pushed = proving === null || proving.head === null ? null : await prove(found.agent, proving.branch, proving.head);
    return { ...found, now, pushed };
  }

  /**
   * Where a start spawns, or why it can't: in the previous agent's environment for a join; in a new
   * one of the placement named, or its previous agent's, on a branch cut from its branch for a move;
   * else where the placement named says, a worktree on the regional manager's machine by default.
   */
  async function spotOf(coordinatorId: CoordinatorId, issueId: IssueId, asked: Asked, prove: Prove): Promise<Spot | { refused: string }> {
    const handover = handoverOf(asked.kind, asked, await previousFor(coordinatorId, issueId, asked, prove));
    if ("refused" in handover) return handover;
    if (handover.kind === "join") return handover;
    const { placement, base, ref } = handover.kind === "cut" ? { ...handover, ref: refOf(handover.base) } : { placement: asked.placement ?? WORKTREE, base: { kind: "default" } as const, ref: null };
    const manager = await listed(coordinatorOf(coordinatorId).threadId);
    // why its machine: a worktree agent gets its fresh worktree there, as a child of a live thread does from bb.
    return { placement, environment: environmentOf(placement, manager?.environmentHostId ?? null, ref), base, checkout: NO_CHECKOUT };
  }

  /**
   * The issue as the store has it now, with the brief its agent starts from, or why no agent can
   * start on it (`view`: as read just now), as when it is a parent. Call with no await before the
   * write it allows.
   */
  function startable(coordinatorId: CoordinatorId, issueId: IssueId, view: IssueView, { execution, inherited }: RunsOn): { issue: Issue; brief: string } | { refused: string } {
    const issue = issueOf(coordinatorId, issueId);
    const final = finalText(issue, view) ?? capRefusal(view) ?? parentText(issue, store.issues(coordinatorId)) ?? followUpRefusal(view, store.originOf(coordinatorId, issueId));
    if (final !== null) return { refused: final };
    const planned = briefToStart(issue);
    if ("refused" in planned) return planned;
    if (issue.verifier !== null && sameModel(issue.verifier, execution)) {
      return {
        refused: `${issue.id}'s verifier is ${executionText(issue.verifier)}, so an agent on ${inherited === null ? "it" : "your own model"} couldn't be checked by another model. Name another execution, or change ${issue.id}'s verifier with issue_update.`,
      };
    }
    return { issue, brief: planned.brief };
  }

  /**
   * Starts an agent on the issue; a handover when the issue has or had one. It runs as its issue's
   * turn (issue-turns.ts), so it decides on facts no other operation on the issue changes before it
   * is done. The order keeps a sandbox alive, where nothing waits once the last live thread is
   * archived (SH5):
   * 1. refuse a closed issue, one locked at its cap (capRefusal) or a parent; else decide where it runs and
   *    on what, from what bb has now; a refusal changes nothing. A move
   *    reads the previous agent's environment, and its pull request when it cuts through origin;
   * 2. quiet the issue for the new agent (see quietIssue): take back what the plugin queued for any
   *    of its threads, the holder's included, then stop every live thread the plugin started for
   *    the issue, idle ones too, and confirm each, never archiving one: a stopped thread keeps its
   *    environment (SH1 (b), SH5). Anything bb doesn't confirm refuses the start, holder and
   *    record intact;
   * 3. a move out of a live environment reads it again, now that nothing runs there, and is refused
   *    if what it found no longer allows the cut; then end the holder as replaced, supersede the
   *    issue's open checks and insert the new agent, together;
   * 4. spawn: a reuse wakes a suspended sandbox and keeps a retiring worktree (SH1). bb refusing it,
   *    as for an environment removed since step 1, ends the new agent as spawn-failed.
   */
  function start(coordinatorId: CoordinatorId, request: StartRequest): Promise<StartOutcome | Busy> {
    return turns.run(coordinatorId, request.issueId, async () => {
      // why first: its await must not sit between the start's last checks and its writes (takeOver).
      const forge = await forgeOf(coordinatorId);
      const prove = provenOnce(coordinatorId);
      const decided = await decide(coordinatorId, request, prove);
      if ("refused" in decided) return { kind: "refused", reason: decided.refused };
      const taken = await takeOver(coordinatorId, decided, prove);
      if ("refused" in taken) return { kind: "refused", reason: taken.refused };
      return spawn(coordinatorId, decided, taken, forge);
    });
  }

  /**
   * The forge the regional manager's project is on, for the agent's first message (null: on none the
   * plugin reads). why caught: bb failing to say the project's remote must not fail a start; the
   * message then says nothing of a forge, as on a remote the plugin can't read.
   */
  async function forgeOf(coordinatorId: CoordinatorId): Promise<ForgeRepo | null> {
    try {
      return await prs.forgeOf(coordinatorId);
    } catch {
      return null;
    }
  }

  /**
   * A start's push proofs: the pull request or merge request read fresh from its forge (readNow),
   * and read again only when asked at another branch or head. why fresh: a saved read is what the
   * forge showed at an earlier minute, and the branch may have moved since, back included. why
   * once per head: a move is judged twice, before and after the holder stops, and the second needs
   * no new read while the head it compares is the same.
   */
  function provenOnce(coordinatorId: CoordinatorId): Prove {
    let last: { branch: string; head: string; read: Promise<PrRead> } | null = null;
    return (agent, branch, head) => {
      if (last === null || last.branch !== branch || last.head !== head) last = { branch, head, read: prs.readNow(coordinatorId, agent, branch) };
      return last.read;
    };
  }

  /** Step 1: where the agent starts and what it runs on, from what bb and the store have now; changes nothing. */
  async function decide(coordinatorId: CoordinatorId, { issueId, from, execution, placement }: StartRequest, prove: Prove): Promise<Decided | { refused: string }> {
    const filed = store.issue(coordinatorId, issueId);
    if (filed === null) return { refused: `You have no issue ${issueId}. crew_catch_up lists your issues.` };
    // why first, before where it would run is read: a closed issue takes no agent, one locked at its cap none until the user answers, which leads a parent's refusal too, and a parent never has one, so nothing its earlier agents left, their environments or pull requests, bears on it.
    const { view } = await readIssue(bb, store, filed);
    const refused = finalText(filed, view) ?? capRefusal(view) ?? parentText(filed, store.issues(coordinatorId)) ?? followUpRefusal(view, store.originOf(coordinatorId, issueId));
    if (refused !== null) return { refused };
    const named = placement === undefined ? null : placementOf(placement, await placementFacts(coordinatorId));
    if (named !== null && "refused" in named) return named;
    const asked: Asked = { kind: filed.kind, from, placement: named };
    const spot = await spotOf(coordinatorId, filed.id, asked, prove);
    if ("refused" in spot) return { refused: `Nothing changed. ${spot.refused}` };
    const merging = branchRefusal(filed.id, keptBranch(coordinatorId, filed.id), asked, spot);
    if (merging !== null) return { refused: `Nothing changed. ${merging}` };
    const runsOn = await executionFor(coordinatorOf(coordinatorId), execution, spot.environment, whereText(spot));
    if ("refused" in runsOn) return runsOn;
    // why read again: where it runs was read with awaits since, while a merge may have made it Done; this read is the last before quieting.
    const ready = startable(coordinatorId, filed.id, (await readIssue(bb, store, filed)).view, runsOn);
    if ("refused" in ready) return ready;
    const after = store.agents(coordinatorId).filter((agent) => agent.issueId === filed.id && agent.threadId !== null).at(-1)?.id ?? null;
    return { issueId: filed.id, asked, spot, runsOn, after };
  }

  /**
   * Steps 2 and 3: quiets the issue (see quietForStart), then gives it to the new agent. Refused when
   * quieting is, when a move's cut no longer holds, and when the issue can no longer start an agent
   * or changed hands meanwhile, saying what quieting did.
   */
  async function takeOver(coordinatorId: CoordinatorId, decided: Decided, prove: Prove): Promise<Taken | { refused: string }> {
    const { issueId, runsOn } = decided;
    const holder = holderOf(store.agents(coordinatorId), issueId);
    const quieted = await quietForStart(coordinatorId, issueId, holder);
    if ("refused" in quieted) return quieted;
    // why judge a move again: what the previous agent's environment held was read before its turn
    // was stopped, and it may have committed, pushed, switched branch or left files since.
    const spot = decided.spot.base.kind === "cut" ? await spotOf(coordinatorId, issueId, decided.asked, prove) : decided.spot;
    if ("refused" in spot) return { refused: `${quieted.did}${spot.refused}` };
    const turnSeq = holder === null || holder.threadId === null ? null : await judgedBeforeEnd({ ...holder, threadId: holder.threadId });
    // why decide again here, with no await from here to the write: while the issue quieted, a merge
    // may have made it Done, or the manager filed a sub-issue under it.
    const { view } = await readIssue(bb, store, { coordinatorId, id: issueId });
    const now = startable(coordinatorId, issueId, view, runsOn);
    if ("refused" in now) return { refused: `${quieted.did}${now.refused}` };
    const next: NewAgent = { coordinatorId, issueId, ticket: randomUUID(), ...spot, execution: runsOn.execution, at: Date.now() };
    const agentId = holder === null ? store.insertAgent(next) : store.replaceAgent(holder, leftBy(holder, turnSeq), next);
    if (agentId === null) return { refused: `${quieted.did}${issueId} changed hands meanwhile. crew_catch_up shows who holds it now.` };
    return { ...now, blockedBy: view.blockedBy, spot, agentId, ticket: next.ticket, replaced: holder?.id ?? null, withdrawn: quieted.withdrawn };
  }

  /**
   * Quiets the issue for a new agent (see quietIssue), which replaces the holder: what the plugin
   * queued for any of the issue's threads is taken back, and the manager's messages to agents among
   * it are returned to be quoted. Returns those, and what it did in words (`did`), to lead a refusal
   * that follows; else why the start is refused, with what it did. why a message left in bb's
   * queue, as one a person queued, refuses: once sent, it wakes its thread beside the new agent.
   */
  async function quietForStart(coordinatorId: CoordinatorId, issueId: IssueId, holder: Agent | null): Promise<{ withdrawn: Withdrawn[]; did: string } | { refused: string }> {
    const quieted = await quietIssue(bb, store, coordinatorId, issueId, { kind: "new-agent" });
    const holds = holder === null ? "" : ` and ${holder.id} still holds ${issueId}`;
    switch (quieted.kind) {
      case "quiet": {
        const did = didText(quieted);
        return { withdrawn: quieted.withdrawn, did: did === "" ? "" : `${did}nothing else changed: ` };
      }
      case "left":
        return { refused: `${unquietText(quieted)}; once sent, it would wake ${recipientsText(quieted.left)} beside a new agent, so no agent started${holds}. Call agent_start again once bb has sent or deleted it.` };
      case "unstopped":
        return { refused: `${unquietText(quieted)}, so no agent started${holds}. Call agent_start again once it has stopped.` };
      default:
        return quieted satisfies never;
    }
  }

  /** Step 4: spawns the inserted agent's thread with its first message; one bb refuses ends as spawn-failed. */
  async function spawn(coordinatorId: CoordinatorId, { runsOn, after }: Decided, { issue, brief, blockedBy, spot, agentId, ticket, replaced, withdrawn }: Taken, forge: ForgeRepo | null): Promise<StartOutcome> {
    const { execution, inherited } = runsOn;
    const carried = carriedOf(coordinatorId, spot);
    const succession: Succession = { after, replaced, withdrawn, carried };
    const started = (threadId: string): StartOutcome => ({ kind: "started", agentId, threadId, execution, inherited: inherited !== null, blockedBy, ...succession });
    onChange(coordinatorId);
    const files = memory.of(coordinatorId);
    try {
      const prompt = agentBrief(
        agentId,
        coordinatorOf(coordinatorId).threadId,
        { ...issue, brief, decisions: store.issueDecisions(coordinatorId, issue.id) },
        { base: spot.base, branch: carried?.branch ?? null, pr: carried?.pr ?? null, earlier: store.record(coordinatorId, issue.id) },
        { crewRules: files.read(CREW_FILE).text, index: files.read(MEMORY_INDEX).text },
        forge,
      );
      return started(await spawner.agent(ticket, { coordinator: coordinatorOf(coordinatorId), title: issue.title, environment: spot.environment, execution, serviceTier: inherited?.serviceTier ?? null, prompt }));
    } catch (error) {
      // why read again: bb may have made the thread and bound it through thread.created, with only its answer lost.
      const threadId = store.agent(coordinatorId, agentId)?.threadId ?? null;
      if (threadId !== null) return started(threadId);
      inbox.endAgent({ coordinatorId, id: agentId, issueId: issue.id }, "spawn-failed", null, false);
      return { kind: "failed", agentId, error: error instanceof Error ? error.message : String(error), ...succession };
    } finally {
      onChange(coordinatorId);
    }
  }

  /**
   * The handoff the agent leaves as it ends: its latest, while it stands against its thread's latest
   * turn (`turnSeq`), whose end was judged just before (turn-end.ts). Read from the store, with no
   * await before the write it goes into.
   */
  function leftBy(agent: Agent, turnSeq: number | null): HandoffId | null {
    const latest = store.latestHandoff(agent.coordinatorId, agent.id);
    return latest !== null && currencyOf(latest.handoff, turnSeq) === "current" ? latest.handoff.id : null;
  }

  /** What a start carries over from the previous agent, with its branch's change request while open as last read; null for a clean start. */
  function carriedOf(coordinatorId: CoordinatorId, { base, placement, checkout }: Spot): Carried | null {
    const openPr = (branch: string | null): PrNumber | null => {
      const pr = branch === null ? null : (store.prOfBranch(coordinatorId, branch)?.snapshot ?? null);
      return pr?.state === "open" ? { forge: pr.forge, number: pr.number } : null;
    };
    switch (base.kind) {
      case "default":
        return null;
      case "joined":
        return { kind: "joined", from: base.from, placement, branch: checkout.branch, pr: openPr(checkout.branch) };
      case "cut":
        return { ...base, placement, pr: openPr(base.branch) };
      default:
        return base satisfies never;
    }
  }

  /**
   * Ends the agent as `how`, in its issue's turn, with the handoff it leaves: its standing one, its
   * latest turn's end judged first (turn-end.ts), or for a deleted thread, whose turns can't be read,
   * its latest unless a turn's end voided it. Its issue returns to Todo, and its regional manager is
   * told, unless the issue keeps its place (keepsPlaceAfterEnd): closed, merged, or placed by that
   * handoff. why judge here: a stop during, or right after, an errand that left the code unchanged
   * leaves the issue where its done handoff placed it, never in Todo, and the thread no longer runs,
   * so the read wakes nothing. why bb first and the store right after, with no await between: the
   * manager closing the issue meanwhile is seen.
   */
  async function end({ coordinatorId, id }: Agent, how: Extract<EndedHow, "stopped" | "archived" | "deleted">): Promise<void> {
    const agent = agentOf(coordinatorId, id);
    if (agent.ended !== null) return;
    const turnSeq = how === "deleted" || agent.threadId === null ? null : await judgedBeforeEnd({ ...agent, threadId: agent.threadId });
    const { view } = await readIssue(bb, store, { coordinatorId, id: agent.issueId });
    const leftId = leftBy(agent, turnSeq);
    const left = leftId === null ? null : store.handoff(leftId);
    const issue = issueOf(coordinatorId, agent.issueId);
    inbox.endAgent(agent, how, leftId, keepsPlaceAfterEnd(issue, left, acceptedOf(store.record(coordinatorId, agent.issueId)), view.pr));
    onChange(coordinatorId);
  }

  /**
   * Ends an agent whose thread bb archived or deleted, unless its issue's turn is taken; then the
   * tick's next pass does, as it does for any event missed. why not wait: bb already stopped the
   * thread, so nothing runs meanwhile.
   */
  async function endIfFree(agent: Agent, how: "archived" | "deleted"): Promise<void> {
    await turns.runIfFree(agent.coordinatorId, agent.issueId, () => end(agent, how));
  }

  /** What keeps the issue on its pull request's branch now (see KeptBranch); null: nothing. */
  function keptBranch(coordinatorId: CoordinatorId, issueId: IssueId): KeptBranch | null {
    const merge = mergeAnswer(capQuestionsOf(store.decisions(coordinatorId), issueId));
    if (merge !== null) return { kind: "merge", questionId: merge.id };
    return acceptedOf(store.record(coordinatorId, issueId)) === null ? null : { kind: "accepted" };
  }

  /**
   * capRefusal, on the issue's view read now, but only while a cap question of it is unanswered:
   * else nothing can lock it, and nothing of bb is read. Call in the issue's turn.
   */
  async function capRefusalNow(coordinatorId: CoordinatorId, issueId: IssueId): Promise<string | null> {
    if (unansweredCapQuestion(capQuestionsOf(store.decisions(coordinatorId), issueId)) === null) return null;
    return capRefusal((await readIssue(bb, store, { coordinatorId, id: issueId })).view);
  }

  /** The agent as stored now. why throw: a tool resolved it from the store, and agents are kept while their regional manager is. */
  function agentOf(coordinatorId: CoordinatorId, id: AgentId): Agent {
    const agent = store.agent(coordinatorId, id);
    if (agent === null) throw new Error(`The agent ${id} of ${coordinatorId} is missing.`);
    return agent;
  }

  /** why throw: an agent is inserted on an issue of its regional manager, and issues are never deleted. */
  function issueOf(coordinatorId: CoordinatorId, issueId: IssueId): Issue {
    const issue = store.issue(coordinatorId, issueId);
    if (issue === null) throw new Error(`The issue ${issueId} of ${coordinatorId} is missing.`);
    return issue;
  }

  /** Removes a regional manager whose thread bb deleted, with everything it owns. */
  function remove(id: CoordinatorId): void {
    store.removeCoordinator(id);
    onRemoved(id);
  }

  return {
    start,

    /**
     * Sends the text as a message from the regional manager: it steers a running turn, starts one,
     * or waits in bb's queue. In its issue's turn, to an agent that still holds it, so a handover
     * never has it wake the agent it replaced; a handover takes back one still waiting in the queue.
     * Refused while the issue is locked at its cap (capRefusalNow), even to an agent that ended.
     * Then it quiets the issue's other threads, its verifiers' and any ended agent's (see
     * quietIssue), as the agent never runs beside its own verifier; while they aren't quiet, it
     * sends nothing. It leaves the check of the agent's done handoff as it is: whether that handoff
     * is still the agent's last word is a fact about its code, judged as the turn the message starts
     * ends (turn-end.ts). Left unchanged, the check goes on, its reviewer or verifier stopped by the
     * quiet and resumed as after any stop; changed, the handoff is voided and the check dropped with it.
     */
    message: ({ coordinatorId, id, issueId }: Agent, text: string): Promise<MessageOutcome | Busy> =>
      turns.run(coordinatorId, issueId, async () => {
        // why before whether the agent ended: a replaced agent's issue is locked too, and every other answer points at agent_start, which the lock refuses.
        const capped = await capRefusalNow(coordinatorId, issueId);
        if (capped !== null) return { kind: "capped", reason: capped };
        const agent = agentOf(coordinatorId, id);
        if (agent.ended !== null) return { kind: "already-ended", how: agent.ended.how };
        if (agent.threadId === null) return { kind: "unbound" };
        const quieted = await quietIssue(bb, store, coordinatorId, issueId, { kind: "thread", threadId: agent.threadId });
        if (quieted.kind !== "quiet") return { kind: "unquiet", unquiet: quieted };
        const { delivery } = await bb.sdk.threads.send({
          threadId: agent.threadId,
          senderThreadId: coordinatorOf(coordinatorId).threadId,
          mode: "auto",
          input: [{ type: "text", text, mentions: [] }],
        });
        onChange(coordinatorId);
        return { kind: delivery };
      }),

    /**
     * Stops the agent's thread, idle or not (see stopThreads), and ends the agent once bb no longer
     * runs it; then archives its thread when asked, which destroys a sandbox no other thread lives
     * in. Never archives otherwise. In its issue's turn, so an agent a handover replaced meanwhile is
     * already ended, and its thread, now its successor's environment, is never archived.
     */
    stop: ({ coordinatorId, id, issueId }: Agent, archive: boolean): Promise<StopOutcome | Busy> =>
      turns.run(coordinatorId, issueId, async () => {
        const agent = agentOf(coordinatorId, id);
        if (agent.ended !== null) return { kind: "already-ended", how: agent.ended.how };
        const { threadId } = agent;
        const [unstopped] = threadId === null ? [] : (await stopThreads(bb, [threadId])).unstopped;
        if (unstopped !== undefined) return { kind: "still-running", why: unstopped.why };
        await end(agent, "stopped");
        if (archive && threadId !== null) await bb.sdk.threads.archive({ threadId });
        onChange(coordinatorId);
        return { kind: "stopped", archived: archive && threadId !== null };
      }),

    /** The user archived the agent's thread in bb. */
    archived: (agent: Agent) => endIfFree(agent, "archived"),

    /**
     * bb deleted the agent's thread. If its regional manager's thread is gone too, bb is deleting
     * the manager, which deletes its agents with it: the manager is removed instead, whichever
     * thread's event comes first, so nothing is told to a thread that no longer exists.
     */
    async deleted(agent: Agent): Promise<void> {
      const manager = await listed(coordinatorOf(agent.coordinatorId).threadId);
      if (manager === null || manager.deletedAt !== null) return remove(agent.coordinatorId);
      await endIfFree(agent, "deleted");
    },

    remove,

    /**
     * The tick's pass: removes every regional manager bb deleted, and ends every agent whose thread bb
     * archived or deleted, for events missed while the plugin wasn't listening. why it doesn't wait
     * for the ends: each runs in its issue's turn, if free, and a call bb never answers there must
     * not hold up the tick's other passes.
     */
    async reconcile(): Promise<void> {
      for (const coordinator of store.coordinators()) {
        const holders = store.agents(coordinator.id).filter((agent): agent is Agent & { threadId: string } => agent.ended === null && agent.threadId !== null);
        const threads = await threadsById(bb, [coordinator.threadId, ...holders.map(({ threadId }) => threadId)]);
        const manager = threads.get(coordinator.threadId);
        if (manager === undefined || manager.deletedAt !== null) {
          remove(coordinator.id);
          continue;
        }
        for (const agent of holders) {
          const thread = threads.get(agent.threadId);
          const how = thread === undefined || thread.deletedAt !== null ? "deleted" : thread.archivedAt !== null ? "archived" : null;
          if (how !== null) endIfFree(agent, how).catch((error: unknown) => bb.log.warn(`Could not end ${agent.id}, whose thread was ${how}; the next tick tries again: ${messageOf(error)}`));
        }
      }
    },
  };
}

/** Why no agent can start on the issue: the manager closed it, or a merge made it Done (`view`: as read just now); null when one can. */
/**
 * Why no agent may start on the issue, nor be messaged on it, leading with the reason: the plugin
 * asked the user at its cap of failed verdicts and they haven't answered, while the issue is open
 * (IssueView capLock), as `view`, read just now, places it. Offers only moves that work while it
 * holds. null: nothing locks it, as on a closed issue. Call in the issue's turn, before anything is
 * quieted or started, with no await between the view's read and this.
 */
function capRefusal(view: IssueView): string | null {
  const { issue: { id }, capLock } = view;
  if (capLock === null) return null;
  const offered = capLock.options.map((option) => `"${option}"`).join(", ");
  return `${id} failed verification ${capLock.cap} times, so the plugin asked the user (${capLock.id}) to choose ${offered}, and until they answer no agent starts on ${id} and none is messaged on it. ${capMovesText(id, capLock.id, view)}`;
}

/**
 * What keeps an issue on its pull request's branch: the user's answer to merge it as is (`merge`,
 * rounds/cap.ts mergeAnswer, by its question's id), or the manager's accept of its latest failure
 * (`accepted`, status.ts acceptedOf), which waits In review for that pull request's merge.
 */
type KeptBranch = { kind: "merge"; questionId: string } | { kind: "accepted" };

/**
 * Why no agent may start on the issue `id` where `spot` places it: something keeps it on its pull
 * request's branch (`kept`, null: nothing), and the start would leave that branch, which the issue's
 * branch (agent.ts issueBranch) would no longer name, so its merge would never make it Done. Only a
 * join, in its last agent's environment on that branch, goes. null: nothing keeps it, or it joins.
 */
function branchRefusal(id: IssueId, kept: KeptBranch | null, { from, placement }: Asked, spot: Spot): string | null {
  if (kept === null || spot.base.kind === "joined") return null;
  const because = kept.kind === "merge" ? `The user chose to merge ${id} as it is (${kept.questionId})` : `${id} was accepted as it is and waits In review for its pull request to merge`;
  const why = `${because}, so an agent starts on it only in its last agent's environment, on its pull request's branch: on a new branch, that pull request would be left behind and its merge wouldn't make ${id} Done.`;
  if (from === "default" || placement !== null) return `${why} Start one with no from or placement.`;
  return `${why} bb has removed that environment, so no agent can continue there: ask the user to merge the pull request themselves, which makes ${id} Done.`;
}

/**
 * Why no agent may start on a follow-up yet: the issue whose pass or accept filed it (`origin`, checks-store.ts
 * originOf; null: it is no follow-up) is still open among what blocks it (`view`, read just now), so
 * its default branch lacks the work the follow-up's findings are about. why only a follow-up's
 * origin: every other dependency informs and never refuses (relations.ts). null when one may start.
 */
function followUpRefusal(view: IssueView, origin: FollowUpOrigin | null): string | null {
  if (origin === null) return null;
  const open = view.blockedBy.find(({ id }) => id === origin.issueId);
  if (open === undefined) return null;
  const { id } = view.issue;
  return `${id} is the follow-up of ${open.id}, which is ${STATUS_LABELS[open.status]}: its agent starts only once ${open.id} is Done, from a default branch that has ${open.id}'s work. Wait for ${open.id} to close, which crew_catch_up announces as unblocking ${id}; or cancel ${id} with issue_update if it isn't wanted.`;
}

function finalText(issue: Issue, view: IssueView): string | null {
  if (issue.closed !== null) return `${issue.id} is ${issue.closed.as === "canceled" ? "canceled" : "accepted as done"}, so no agent can start on it.`;
  return view.status === "done" ? `${issue.id} is Done (${headlineText(view)}), so no agent can start on it.` : null;
}

/** Where the agent would run, in words, for a refusal of what it would run on. */
const whereText = ({ base, placement }: Spot): string => (base.kind === "joined" ? `${base.from}'s environment` : placementText(placement));

/** Why no agent can start on the issue: it is a parent; null when it isn't. */
function parentText(issue: Issue, issues: readonly Issue[]): string | null {
  const subIssues = issues.filter(({ parentId }) => parentId === issue.id).map(({ id }) => id);
  return subIssues.length === 0 ? null : `${issue.id} has sub-issues (${subIssues.join(", ")}), and a parent has no agent of its own: start agents on them.`;
}

/** An execution in words: `codex gpt-5.4 (high)`. */
export const executionText = ({ providerId, model, reasoningLevel }: Execution): string => `${providerId} ${model}${reasoningLevel === "" ? "" : ` (${reasoningLevel})`}`;

function placementText(placement: Placement): string {
  switch (placement.kind) {
    case "worktree":
      return "a fresh worktree on your machine";
    case "provider":
      return `a new ${placement.environmentProviderId} environment, read on bb's primary machine`;
    default:
      return placement satisfies never;
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
