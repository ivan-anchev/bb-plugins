import type { NewThreadRequest } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import type { Execution } from "./execution.ts";
import type { Handed, HandoffId } from "./handoff.ts";
import type { IssueId } from "../issue/issue.ts";
import { acceptedOf } from "../issue/status.ts";
import type { Check } from "../verdict/check.ts";
import { shipsCode, type Kind } from "../issue/kind.ts";
import type { CoordinatorId } from "../role.ts";
import type { CheckoutRead } from "../verdict/checkout.ts";
import type { PrRead } from "../verdict/pr.ts";

type EnvironmentArgs = NewThreadRequest["environment"];

export const agentIdSchema = z.string().regex(/^a[1-9][0-9]*$/, "An agent id is a1, a2 and so on").brand<"agentId">();
export type AgentId = z.infer<typeof agentIdSchema>;

const worktreePlacementSchema = z.object({ kind: z.literal("worktree") });

const machineInputsSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));
type MachineInputs = z.infer<typeof machineInputsSchema>;

export const requestedPlacementSchema = z.discriminatedUnion("kind", [
  worktreePlacementSchema,
  z.object({ kind: z.literal("provider"), environmentProviderId: z.string().min(1), machineInputs: machineInputsSchema.optional() }),
]);
export type RequestedPlacement = z.infer<typeof requestedPlacementSchema>;

export type EnvironmentProvider = {
  id: string;
  inputs: unknown;
  acceptsEmptyInputs: boolean;
  environmentProviderId?: string;
  machineProviderId: string | null;
  machineInputs?: unknown;
  machineAcceptsEmptyInputs?: boolean;
};

export type PlacementFacts = { providers: readonly EnvironmentProvider[]; defaultBranch: string | null };

const PROJECT_CHECKOUT = "project-checkout";

const providerInputsSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("defaults") }),
  z.object({ kind: z.literal("new-branch"), baseBranch: z.string().min(1) }),
]);
type ProviderInputs = z.infer<typeof providerInputsSchema>;

export const placementSchema = z.discriminatedUnion("kind", [
  worktreePlacementSchema,
  z.object({
    kind: z.literal("provider"),
    environmentProviderId: z.string().min(1),
    inputs: providerInputsSchema,
    machine: z.object({ machineProviderId: z.string().min(1), inputs: machineInputsSchema }).nullable(),
  }),
]);
export type Placement = z.infer<typeof placementSchema>;

export function placementOf(requested: RequestedPlacement, { providers, defaultBranch }: PlacementFacts): Placement | { refused: string } {
  if (requested.kind === "worktree") return requested;
  const { environmentProviderId, machineInputs } = requested;
  const provider = providers.find(({ id }) => id === environmentProviderId);
  if (provider === undefined) return { refused: `bb has no environment provider ${environmentProviderId}. It has: ${providers.map(({ id }) => id).join(", ")}.` };
  if (provider.inputs !== null && !provider.acceptsEmptyInputs) return { refused: `${environmentProviderId} needs inputs agent_start can't give it.` };
  const machine = machineOf(provider, machineInputs);
  if (machine !== null && "refused" in machine) return machine;
  const baseBranch = machine !== null && provider.environmentProviderId === PROJECT_CHECKOUT ? defaultBranch : undefined;
  if (baseBranch === null) return { refused: "bb records no default branch for this project, so the agent's branch can't be made from it. Use a worktree placement." };
  const inputs: ProviderInputs = provider.inputs === null ? { kind: "none" } : baseBranch === undefined ? { kind: "defaults" } : { kind: "new-branch", baseBranch };
  return { kind: "provider", environmentProviderId, inputs, machine };
}

function machineOf(
  { id, machineProviderId, machineInputs: takes, machineAcceptsEmptyInputs }: EnvironmentProvider,
  inputs: MachineInputs | undefined,
): { machineProviderId: string; inputs: MachineInputs } | null | { refused: string } {
  if (machineProviderId === null || takes === undefined || takes === null) {
    return inputs === undefined ? null : { refused: `${id} makes no machine that takes inputs, so leave out machineInputs.` };
  }
  if (inputs === undefined && machineAcceptsEmptyInputs !== true) return { refused: `${id} needs machineInputs: \`bb environment providers --json\` shows what its machine takes.` };
  return { machineProviderId, inputs: inputs ?? {} };
}

export function environmentOf(placement: Placement, hostId: string | null, ref: string | null): EnvironmentArgs {
  switch (placement.kind) {
    case "worktree":
      return { type: "host", hostId: hostId ?? undefined, workspace: { type: "managed-worktree", baseBranch: ref === null ? { kind: "default" } : { kind: "named", name: ref } } };
    case "provider": {
      const { environmentProviderId, inputs, machine } = placement;
      return { type: "provider", environmentProviderId, inputs: inputsOf(inputs, ref), ...(machine && { machine: { type: "new", ...machine } }) };
    }
    default:
      return placement satisfies never;
  }
}

function inputsOf(inputs: ProviderInputs, ref: string | null): Extract<EnvironmentArgs, { type: "provider" }>["inputs"] {
  switch (inputs.kind) {
    case "none":
      return null;
    case "defaults":
      return {};
    case "new-branch":
      return { branch: { kind: "new", baseBranch: ref ?? inputs.baseBranch } };
    default:
      return inputs satisfies never;
  }
}

export const baseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("default") }),
  z.object({ kind: z.literal("joined"), from: agentIdSchema }),
  z.object({ kind: z.literal("cut"), from: agentIdSchema, branch: z.string().min(1), via: z.enum(["local", "origin"]), head: z.string().min(1).nullable() }),
]);
export type Base = z.infer<typeof baseSchema>;
type Cut = Extract<Base, { kind: "cut" }>;

export const refOf = ({ branch, via }: Pick<Cut, "branch" | "via">): string => (via === "origin" ? `origin/${branch}` : branch);

export type AgentCheckout = { environmentId: string | null; branch: string | null; head: string | null };

export const endedHowSchema = z.enum(["stopped", "archived", "deleted", "replaced", "spawn-failed"]);
export type EndedHow = z.infer<typeof endedHowSchema>;

export type Agent = {
  id: AgentId;
  coordinatorId: CoordinatorId;
  issueId: IssueId;
  placement: Placement;
  base: Base;
  execution: Execution;
  threadId: string | null;
  checkout: AgentCheckout;
  fixRounds: number;
  startedAt: number;
  ended: null | { how: EndedHow; at: number; left: HandoffId | null };
};

export const branchOf = (agent: Pick<Agent, "checkout">, thread: { environmentBranchName: string | null } | null): string | null =>
  agent.checkout.branch ?? thread?.environmentBranchName ?? null;

export const holderOf = <A extends Pick<Agent, "issueId" | "ended">>(agents: readonly A[], issueId: IssueId): A | null =>
  agents.find((agent) => agent.issueId === issueId && agent.ended === null) ?? null;

export const startFromSchema = z.enum(["previous", "default"]);
export type StartFrom = z.infer<typeof startFromSchema>;

export type Previous = { agent: Agent; environmentId: string | null; branch: string | null; now: CheckoutRead | null; pushed: PrRead | null };

type Handover =
  | { kind: "clean" }
  | { kind: "join"; base: Extract<Base, { kind: "joined" }>; placement: Placement; environment: EnvironmentArgs; checkout: AgentCheckout }
  | { kind: "cut"; base: Cut; placement: Placement };

type HandoverRequest = { from: StartFrom; placement: Placement | null };

export const startsClean = (kind: Kind, from: StartFrom): boolean => from === "default" || !shipsCode(kind);

export function handoverOf(kind: Kind, request: HandoverRequest, previous: Previous | null): Handover | { refused: string } {
  if (previous === null || startsClean(kind, request.from)) return { kind: "clean" };
  const { agent, environmentId, branch } = previous;
  const to = moveTo(request.placement, previous);
  if (to === null && environmentId !== null) {
    return {
      kind: "join",
      base: { kind: "joined", from: agent.id },
      placement: agent.placement,
      environment: { type: "reuse", environmentId },
      checkout: { environmentId, branch, head: agent.checkout.head },
    };
  }
  const cut = cutRef(previous, to ?? agent.placement);
  return "refused" in cut ? cut : { kind: "cut", base: cut, placement: to ?? agent.placement };
}

export const moveTo = (named: Placement | null, { agent, environmentId }: Pick<Previous, "agent" | "environmentId">): Placement | null =>
  named ?? (environmentId === null ? agent.placement : null);

type Tip = { branch: string; head: string | null };

export function cutPlan(previous: Omit<Previous, "pushed">, to: Placement): Cut | { prove: Tip } | { refused: string } {
  const { agent, environmentId } = previous;
  const orContinue = environmentId !== null ? "continue in its environment (leave out placement), or " : "";
  if (to.kind === "provider" && to.inputs.kind !== "new-branch") return { refused: `${to.environmentProviderId} takes no branch, so an agent there can't start from ${agent.id}'s: ${orContinue}${CLEAN}` };
  const tip = tipOf(previous);
  if ("refused" in tip) return tip;
  if (to.kind === "worktree" && agent.placement.kind === "worktree") return { kind: "cut", from: agent.id, ...tip, via: "local" };
  return { prove: tip };
}

function tipOf({ agent, environmentId, branch, now }: Omit<Previous, "pushed">): Tip | { refused: string } {
  if (environmentId === null) {
    return branch === null ? { refused: `${agent.id} has no branch on record, so a new environment has nothing to start from: ${CLEAN}` } : { branch, head: agent.checkout.head };
  }
  if (now?.kind !== "read") {
    const why = now === null ? "it wasn't read" : now.reason;
    return { refused: `bb's git plugin can't read ${agent.id}'s environment now (${why}), so what ${agent.id} left uncommitted there is unknown. Continue in it instead (leave out placement; that wakes a sleeping sandbox), or call again once it can be read.` };
  }
  if (now.branch === null) {
    return { refused: `${agent.id}'s environment has no branch checked out (HEAD is detached at ${now.checkout.headSha.slice(0, 7)}), so a new environment has none to start from. Continue in it (leave out placement), or ask ${agent.id} to check out a branch with its commits, then call again.` };
  }
  if (now.checkout.changedFileCount > 0) {
    return { refused: `${agent.id} left ${uncommittedText(now.checkout)} in its environment, which a new environment wouldn't get. Continue in it (leave out placement), or ask ${agent.id} to commit them, then call again.` };
  }
  return { branch: now.branch, head: now.checkout.headSha };
}

function cutRef(previous: Previous, to: Placement): Cut | { refused: string } {
  const plan = cutPlan(previous, to);
  if (!("prove" in plan)) return plan;
  const { agent, environmentId, pushed } = previous;
  const { branch, head } = plan.prove;
  if (head !== null && pushed?.kind === "read" && pushed.pr?.headSha === head) return { kind: "cut", from: agent.id, branch, via: "origin", head };
  const at = head === null ? "the head it left" : `its head ${head.slice(0, 7)}`;
  if (pushed?.kind === "unread") {
    const then = environmentId === null ? `Call again once it can be read, or ${CLEAN}` : "Continue in its environment (leave out placement), or call again once it can be read.";
    return { refused: `Whether ${agent.id}'s branch \`${branch}\` is on origin at ${at} can't be read now: ${pushed.reason}. ${then}` };
  }
  const reaches = "a move with a sandbox on either side reaches the branch only through origin, and only a pull request or merge request whose head is that commit shows it was pushed";
  if (environmentId !== null) {
    return { refused: `${agent.id}'s branch \`${branch}\` isn't shown on origin at ${at}: ${reaches}. Continue in its environment (leave out placement), or call again once a pull request or merge request on \`${branch}\` has that commit as its head.` };
  }
  const removed = `bb removed ${agent.id}'s ${placementName(agent.placement)}, and nothing shows its branch \`${branch}\` reached origin at ${at} (no pull request or merge request has that head)`;
  return { refused: `${removed}: ${keptText(agent.placement)}` };
}

function keptText(placement: Placement): string {
  switch (placement.kind) {
    case "worktree":
      return `its commits are still on that branch on your machine, which a new worktree reaches. Leave out placement, or name a worktree, and the new agent starts on a branch cut from it; a move to a sandbox works once a pull request or merge request on its branch has its head. Or ${CLEAN}`;
    case "provider":
      return `its unpushed commits went with it. ${CLEAN.charAt(0).toUpperCase()}${CLEAN.slice(1)}`;
    default:
      return placement satisfies never;
  }
}

const CLEAN = `start clean with from: "default", which starts from the default branch with every earlier handoff and verdict in the new agent's first message.`;

function uncommittedText({ changedFiles, changedFileCount }: { changedFiles: readonly string[]; changedFileCount: number }): string {
  const more = changedFileCount - changedFiles.length;
  return `${changedFileCount === 1 ? "1 file" : `${changedFileCount} files`} uncommitted (${changedFiles.join(", ")}${more > 0 ? `, and ${more} more` : ""})`;
}

export const placementName = (placement: Placement): string => (placement.kind === "worktree" ? "worktree" : `${placement.environmentProviderId} environment`);

type BranchThread = { environmentBranchName: string | null };

export function issueBranch<A extends Pick<Agent, "id" | "checkout">>(own: readonly A[], threadOf: (agent: A) => BranchThread | null, record: readonly Handed[]): { agent: A; branch: string } | null {
  const accepted = acceptedOf(record);
  if (accepted !== null) return acceptedBranch(own, threadOf, accepted.check);
  for (const agent of [...own].reverse()) {
    const branch = branchOf(agent, threadOf(agent));
    if (branch !== null) return { agent, branch };
  }
  return null;
}

function acceptedBranch<A extends Pick<Agent, "id">>(own: readonly A[], threadOf: (agent: A) => BranchThread | null, { id, subject }: Check): { agent: A; branch: string } | null {
  if (subject.kind !== "handoff") throw new Error(`The accepted check ${id} judged no handoff.`);
  const agent = own.find((each) => each.id === subject.agentId);
  if (agent === undefined) throw new Error(`The accepted check ${id} judged ${subject.agentId}, which isn't among the issue's agents.`);
  const branch = subject.branch ?? threadOf(agent)?.environmentBranchName ?? null;
  return branch === null ? null : { agent, branch };
}
