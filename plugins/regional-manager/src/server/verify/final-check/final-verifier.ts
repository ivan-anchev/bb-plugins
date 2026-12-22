import type { Coordinator } from "../../../contract.ts";
import { environmentOf } from "../../../model/agent/agent.ts";
import { catalogRouting, type Execution } from "../../../model/agent/execution.ts";
import type { Issue } from "../../../model/issue/issue.ts";
import type { FinalCheck } from "../../../model/verdict/check.ts";
import type { CheckoutRead } from "../../../model/verdict/checkout.ts";
import { listedThreads, type ListBb } from "../../agents/threads.ts";
import type { CatalogBb } from "../../execution/catalog.ts";
import { threadExecution, type ThreadExecutionBb } from "../../execution/thread-execution.ts";
import { checkoutReadOf, gitStatusOf, type GitStatusBb } from "../../git-status.ts";
import type { CheckerRequest } from "../../spawn.ts";
import { verifierExecution } from "../verifier-model.ts";

type ListedThread = { id: string; environmentId: string | null; environmentHostId: string | null; archivedAt: number | null; deletedAt: number | null };

export type FinalVerifierBb = ListBb<ListedThread> & CatalogBb & ThreadExecutionBb & GitStatusBb;

export async function finalCheckerRequest(
  bb: FinalVerifierBb,
  { check, coordinator, issue, theirs, prompt }: { check: FinalCheck; coordinator: Coordinator; issue: Issue; theirs: Execution[]; prompt: () => string },
): Promise<CheckerRequest> {
  const manager = (await listedThreads<ListedThread>(bb, [coordinator.workThreadId])).get(coordinator.workThreadId);
  if (manager === undefined) throw new Error("the regional manager's thread was archived or deleted");
  const environment = environmentOf({ kind: "worktree" }, manager.environmentHostId, `origin/${check.subject.defaultBranch}`);
  const execution = await verifierExecution(bb, { named: check.verifier, manager: await threadExecution(bb, coordinator.workThreadId), theirs, routing: catalogRouting(environment) });
  return {
    role: { kind: "verifier", coordinatorId: coordinator.id, issueId: issue.id, checkId: check.id },
    coordinator,
    parentThreadId: coordinator.workThreadId,
    title: `Final check of ${issue.id}: ${issue.title}`,
    environment,
    execution,
    prompt: prompt(),
  };
}

export async function judgedTree(bb: FinalVerifierBb, verifierThreadId: string): Promise<CheckoutRead> {
  const environmentId = (await listedThreads<ListedThread>(bb, [verifierThreadId])).get(verifierThreadId)?.environmentId ?? null;
  if (environmentId === null) return { kind: "unread", reason: "its thread has no environment" };
  return checkoutReadOf(await gitStatusOf(bb, environmentId));
}
