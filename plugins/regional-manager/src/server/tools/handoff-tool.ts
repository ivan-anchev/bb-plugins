// An agent's own tool: agent_handoff, the one structured report it ends with. It is stored whole, so
// the regional manager reads every word through crew_catch_up, and none of it reaches the doorbell.
// The caller's role comes from the plugin's database by its thread id, never from its metadata; the
// agent's id is its generation token, so an agent that no longer holds its issue can't write to it.
import { randomUUID } from "node:crypto";
import type { Agent, AgentCheckout, EndedHow } from "../../model/agent/agent.ts";
import { handoffFieldsSchema, handoffIdSchema, reportOf, type GivenReport } from "../../model/agent/handoff.ts";
import { ATTACHMENT_LIMITS, type GivenAttachment, type Unattached } from "../../model/attachment.ts";
import type { Issue, IssueId } from "../../model/issue/issue.ts";
import type { Check, Repeated } from "../../model/verdict/check.ts";
import { outcome as outcomeOf } from "../../model/verdict/verdict.ts";
import { PIPELINES, shipsCode } from "../../model/issue/kind.ts";
import type { CheckoutRead } from "../../model/verdict/checkout.ts";
import { refusedText, type CopyIn } from "../attachments/copy-in.ts";
import { latestTurnSeq, listedThreads, type TurnsBb } from "../agents/threads.ts";
import { threadExecution, type ThreadExecutionBb } from "../execution/thread-execution.ts";
import { checkoutReadOf, gitStatusOf, type GitStatus, type GitStatusBb } from "../git-status.ts";
import { COMMENT } from "../feed/comment-tool.ts";
import type { Store } from "../store/store.ts";
import type { Verify } from "../verify/verify.ts";
import type { PrWatch } from "../watch/pr-watch.ts";
import { agentOf, failed, refusedBusy, type ToolsBb } from "./tool-kit.ts";

export const HANDOFF = "agent_handoff";

type ListedThread = { id: string; providerId: string; environmentId: string | null; environmentBranchName: string | null; archivedAt: number | null; deletedAt: number | null };

/** The parts of bb the handoff uses: registering it, the thread's turns, what it runs on, its environment and bb's git plugin's read of it. */
type HandoffBb = ToolsBb & TurnsBb & GitStatusBb & ThreadExecutionBb & { sdk: { threads: { list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<ListedThread[]> } } };

type Deps = {
  store: Pick<Store, "roleOfThread" | "agent" | "issue">;
  verify: Pick<Verify, "handoff">;
  prs: Pick<PrWatch, "headBranchOf">;
  /** Copies in the files a thread attaches (copy-in.ts attachmentCopier). */
  copyIn: (threadId: string, given: readonly GivenAttachment[]) => Promise<CopyIn>;
};

export function registerHandoffTool(bb: HandoffBb, { store, verify, prs, copyIn }: Deps): void {
  /** The agent's environment, the branch bb made it on, and bb's git plugin's read of it, once, now, while the agent is awake to hand off; null when its thread has none. */
  async function readEnvironment(threadId: string): Promise<EnvironmentRead | null> {
    const thread = (await listedThreads(bb, [threadId])).get(threadId);
    if (thread === undefined || thread.environmentId === null) return null;
    return { environmentId: thread.environmentId, environmentBranchName: thread.environmentBranchName, status: await gitStatusOf(bb, thread.environmentId) };
  }

  /**
   * The branch a done report's pull request is from, read from GitHub only when the read checkout
   * names no branch, as on a detached HEAD (null: not read, or GitHub couldn't say). why: the pull
   * request it delivers is then the one thing that names where its work was published.
   */
  async function publishedBranch(agent: Agent, environment: EnvironmentRead | null, report: Unattached<GivenReport>): Promise<string | null> {
    if (environment?.status.kind !== "read" || environment.status.branch !== null) return null;
    if (report.status !== "done" || report.delivery.kind !== "commit" || report.delivery.prUrl === null) return null;
    return prs.headBranchOf(agent.coordinatorId, report.delivery.prUrl);
  }

  bb.agents.registerTool({
    name: HANDOFF,
    description:
      "Your report to your regional manager: call it once, as the last thing you do in a turn that ends your work, then stop. Everything in it reaches your regional manager whole. Use status done on a build issue only when every done-criterion is met and committed, and on a research issue once your report is written.",
    instructions: HANDOFF_INSTRUCTIONS,
    presentation: { label: { pending: "Handing off", completed: "Handed off" }, icon: { glyph: "Check" } },
    parameters: handoffFieldsSchema,
    execute: async ({ attachments: given, ...fields }, { threadId }) => {
      const role = store.roleOfThread(threadId);
      if (role?.kind !== "agent") return failed(`${HANDOFF} is refused: only an agent thread of a regional manager hands off, and this thread is not one. Carry on without it.`);
      const caller = agentOf(store, role);
      const issue = store.issue(caller.coordinatorId, caller.issueId);
      // why throw: an agent is inserted on an issue of its regional manager, and issues are never deleted.
      if (issue === null) throw new Error(`The issue ${caller.issueId} of ${caller.coordinatorId} is missing.`);
      if (caller.ended !== null) return endedText(issue.id, caller.ended.how);
      // why only for a kind that ships code: the plugin reads no checkout, through bb's git plugin, of an agent whose commit is not its result.
      const reading = shipsCode(issue.kind) ? readEnvironment(threadId) : null;
      // why at each handoff: the model that made the work is a stored fact, never read from an ended thread.
      const [turnSeq, environment, execution] = await Promise.all([latestTurnSeq(bb, threadId), reading, threadExecution(bb, threadId)]);
      // why throw: this call runs inside a turn, so bb has its turn/started event.
      if (turnSeq === null) throw new Error("bb lists no turn for this thread, so the handoff can't be tied to one. Try again.");
      const report = reportOf(fields, issue.kind);
      if ("refused" in report) return failed(`${HANDOFF} is refused and nothing was saved: ${report.refused}`);
      // why here, after every refusal made before the issue's turn and before that turn: those read no file, and a slow read holds no lock. A repeat refused in the turn (verify.ts handoff) has read its files by then, and saves none of them.
      const { copied, refused } = await copyIn(threadId, given);
      const checkout = reading === null ? NOT_READ : checkoutRead(environment);
      const published = await publishedBranch(caller, environment, report);
      const handoff = { id: handoffIdSchema.parse(randomUUID()), coordinatorId: caller.coordinatorId, issueId: issue.id, agentId: caller.id, at: Date.now(), turnSeq, ...report, attachments: copied };
      const outcome = await verify.handoff({ handoff, checkout, seen: environment === null ? null : checkoutSeen(caller, environment, published), environmentBranchName: environment?.environmentBranchName ?? null, execution });
      if ("busy" in outcome) return refusedBusy(HANDOFF, outcome);
      if ("ended" in outcome) return endedText(issue.id, outcome.ended);
      if ("repeats" in outcome) return failed(repeatText(outcome.repeats));
      // why appended to each result: the handoff recorded, and the agent learns what it left out.
      return `${handedOffText(issue, report, outcome.check?.verdict ?? null)}${refusedText(refused)}`;
    },
  });
}

/** What the agent is told once its handoff recorded, by what checks it next (`verdict`, its check's first; null: no check). */
function handedOffText(issue: Pick<Issue, "id" | "kind">, report: Unattached<GivenReport>, verdict: Check["verdict"] | null): string {
  if (verdict === null && report.status === "done") return `Handed off. Your regional manager has your report, and ${issue.id} is Done: nothing verifies a ${PIPELINES[issue.kind].label.toLowerCase()} issue. Stop here.`;
  if (verdict === null) return "Handed off. Your regional manager has your report. Stop here.";
  if (verdict.state === "waived") return "Handed off. Your regional manager has your report, marked unverified: verification is off. Stop here.";
  if (verdict.state === "could-not-run") return `Handed off. Your regional manager has your report, marked couldn't verify: ${verdict.reason}. Stop here.`;
  return "Handed off. Once this turn of yours ends, a verifier checks your commit against the done-criteria in this environment, and your regional manager gets your report with its verdict. If it fails, its findings may come back to you here, as a message from the verifier. Stop here, and change nothing in this environment until you hear back from the verifier or your regional manager.";
}

/**
 * Why a done handoff of code already checked saves nothing, by where its check stands, and what the
 * agent does instead. why a refusal and not a second handoff showing the old verdict: a stored copy
 * would add a round to the feed and a check with a borrowed verdict; the handoff that stands says it all.
 */
function repeatText({ headSha, check }: Repeated): string {
  return `${HANDOFF} is refused and nothing was saved: ${headSha} is checked out on a clean tree, as when you handed it off, and its check ${checkStands(check)}. That done handoff still stands. Hand off again only once you commit. To tell your regional manager something about this turn, use ${COMMENT}. Stop here.`;
}

/** Where a check a repeat would only repeat stands (check.ts repeatedCheck), as a clause of repeatText. */
function checkStands({ verdict, acceptedAt }: Check): string {
  if (acceptedAt !== null) return "failed verification, and your regional manager accepted it as it is";
  return outcomeOf(verdict) === "pass" ? "passed verification" : "is still under way, and its verdict reaches your regional manager by itself";
}

/** The checkout of an agent whose issue ships no code: never read, and never checked. */
const NOT_READ: CheckoutRead = { kind: "unread", reason: "its issue ships no code, so the plugin read no checkout" };

/** An agent's environment, the branch bb made it on (null: none recorded), and bb's git plugin's read of it. */
type EnvironmentRead = { environmentId: string; environmentBranchName: string | null; status: GitStatus };

/**
 * Where the agent's work is, as read: its branch the one checked out, else the one its delivered
 * pull request is from (`published`), else as recorded; any other field the read can't name keeps
 * what was recorded.
 */
function checkoutSeen(agent: Agent, { environmentId, status }: EnvironmentRead, published: string | null): AgentCheckout {
  return status.kind === "read" ? { environmentId, branch: status.branch ?? published ?? agent.checkout.branch, head: status.headSha ?? agent.checkout.head } : { ...agent.checkout, environmentId };
}

/** The agent's checkout for the verdict, as read (null: its thread has no environment). */
const checkoutRead = (environment: EnvironmentRead | null): CheckoutRead =>
  environment === null ? { kind: "unread", reason: "the agent's thread has no environment" } : checkoutReadOf(environment.status);

const endedText = (issueId: IssueId, how: EndedHow) => failed(`${HANDOFF} is refused: you no longer hold ${issueId} (you were ${how}), so nothing reads a handoff from you. Stop here.`);

const HANDOFF_INSTRUCTIONS = `Ending your work: call agent_handoff once, as your last action, then stop. Your regional manager reads only this report, not your chat.
- status: "done" (a build issue: every done-criterion met and committed; a research issue: your report written), "blocked" (you need a decision, or hit a problem you didn't cause), or "gave-up" (a retried approach failed again).
- summary: one line, up to 120 characters, not opening with the status (it is shown after it, as in "Blocked: <summary>").
- did, concerns, deviations, findings: up to 10 items each, each one fact of up to 300 characters. evidence: up to 10 items of up to 1,000 characters; on a build issue, one per done-criterion, the command you ran and the lines that decide it; with more than 10 criteria, group neighbouring ones in an item, as "Criteria 10–11: …". Use [] for none.
- A build issue's done handoff: headSha (required), the output of \`git rev-parse HEAD\` after your last commit; prUrl, the pull request (merge request on GitLab), if you opened one.
- A research issue's done handoff: report (required), your whole report in markdown, up to 20,000 characters. It names no commit: nothing you commit or push is read.
- attachments: files a person should see beside your claim, such as a screenshot or short recording of a visible change, and a log only when it shows a failure, or something your evidence lines can't carry; never a passing test or check run, whose command and result go in evidence: ${ATTACHMENT_LIMITS}. Each is {path, about}: its absolute path, saved under $BB_THREAD_STORAGE, never in your worktree (an untracked file there fails the clean-tree check), and what it shows in one line, opening "Criterion N:" when it proves one. A file the plugin can't take is left out with its reason, and your handoff still records. [] for none.
A turn that ends without agent_handoff tells your regional manager you stopped without reporting, except after a done handoff on a build issue: it stands until you change its code, so a later turn that commits nothing and leaves your tree clean (opening or updating your pull request, rerunning CI, editing its description, answering a message) needs no handoff: your issue reads In progress while it runs and returns to where it was, with its check, once it ends. A turn that commits, or leaves files uncommitted, ends it: hand off again. While that done handoff still stands, a new done handoff of the same commit on a clean tree, while its check is under way, passed, or failed and was accepted, is refused and saves nothing: hand off again only once you commit.`;
