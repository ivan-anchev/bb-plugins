import type { Handed } from "../../model/agent/handoff.ts";
import { boardGroups, LANE_LABELS, type BoardItem } from "../../model/board/board-groups.ts";
import { decisionsText, type IssueDecision } from "../../model/decision.ts";
import type { Issue, IssueId } from "../../model/issue/issue.ts";
import type { JiraTicket } from "../../model/issue/jira/jira-ticket.ts";
import { isVerified, PIPELINES } from "../../model/issue/kind.ts";
import { issueLinkMarkdown } from "../../model/issue/link/issue-link.ts";
import { isClosed, isReady, type Related, type Relations } from "../../model/issue/relations.ts";
import { headlineText, STATUS_LABELS, type IssueStatus, type IssueView } from "../../model/issue/status.ts";
import { placementName, refOf, type Agent } from "../../model/agent/agent.ts";
import { executionText, type Carried, type StartOutcome, type StopOutcome } from "../agents/agents.ts";
import type { Comment } from "../../model/feed/comment.ts";
import { checkOnRecordInFlight, commentsText, finalCheckText, handoffText, type Lookups } from "../tools/inbox-text.ts";
import { fenced } from "../verify/findings.ts";
import type { FinalCheck } from "../../model/verdict/check.ts";
import { prName } from "../../model/verdict/pr.ts";
import type { Accepted } from "./issues.ts";
import { recipientsText, type Withdrawn } from "./quiet.ts";
import type { IssueRead } from "./views/issue-facts.ts";

const OUTPUT_BUDGET_CHARS = 12_000;

const threadLink = (threadId: string | null): string => (threadId === null ? "no thread" : `@thread:${threadId}`);

export function boardText(reads: readonly IssueRead[] | { error: string }, pluginId: string, backlog: "listed" | "counted"): string {
  if ("error" in reads) return `## Board\n\nCould not read your agents' threads from bb: ${reads.error}. Call crew_catch_up again before relying on any issue's status.`;
  if (reads.length === 0) return "## Board\n\nNo issues yet. File one with issue_create.";
  const listed = reads.filter(({ view }) => !isClosed(view.status) || view.needsYou !== null);
  const ids = new Set(listed.map(({ view }) => view.issue.id));
  const placed = listed.map((read) => ({ ...read, id: read.view.issue.id, parentId: listedParent(read, ids), status: read.view.status, needsYou: read.view.needsYou }));
  const lanes = boardGroups([], placed, { showEmpty: false }).flatMap(({ lane, rows }) => {
    const listed = rows.filter(({ kind }) => kind !== "canceled-sub-issue");
    if (listed.length === 0) return [];
    const heading = `### ${LANE_LABELS[lane]} (${listed.length})`;
    return [lane === "backlog" && backlog === "counted" ? `${heading}\n${BACKLOG_COUNTED}` : [heading, ...listed.flatMap(laneLines)].join("\n")];
  });
  return ["## Board", linkForm(reads[0].view.issue, pluginId), ...lanes, closedLine(reads), readyLine(reads.map(({ view }) => view))].join("\n\n");
}

const BACKLOG_COUNTED = "Not listed, to keep catch-up short: your first catch-up after your context starts or is compacted lists them. Find one with issue_search, by its words or id, and read it whole with issue_read.";

const listedParent = ({ view }: IssueRead, listed: ReadonlySet<IssueId>): IssueId | null => (view.issue.parentId !== null && listed.has(view.issue.parentId) ? view.issue.parentId : null);

const linkForm = (issue: Issue, pluginId: string): string => `Name an issue to the user by its link: ${linksOf(pluginId, issue)(issue.id)} for ${issue.id}, the same with any other id.`;

function laneLines(item: BoardItem<IssueRead>): string[] {
  switch (item.kind) {
    case "unfiled-question":
      return [];
    case "issue":
      return [rowLine(item.issue, item.issue.view.issue.parentId === null ? "top" : "apart"), ...item.subIssues.map((sub) => `  ${rowLine(sub, "indented")}`)];
    case "flagged-sub-issue":
    case "canceled-sub-issue":
      return [rowLine(item.issue, "apart")];
    default:
      return item satisfies never;
  }
}

function rowLine({ view, agent, threadId }: IssueRead, at: "top" | "indented" | "apart"): string {
  const { issue } = view;
  const status = at === "top" ? "" : `; ${STATUS_LABELS[view.status]}`;
  const under = at === "apart" ? `, under ${issue.parentId}` : "";
  const held = view.subIssues !== null ? "; parent" : agent === null ? "" : `; ${agent.id}${agent.ended === null ? `, ${threadLink(threadId)}` : ` (${agent.ended.how})`}`;
  const headline = view.subIssues === null && agent === null && view.needsYou === null ? "" : `: ${headlineText(view)}`;
  return `- ${issue.id} "${issue.title}" (${PIPELINES[issue.kind].label}${status}${held}${under})${headline}${askText(view)}${blockedText(view.blockedBy, "; blocked by ", byId)}${blockedText(view.blocks, "; blocks ", byId)}`;
}

const askText = ({ needsYou, headline }: Pick<IssueView, "needsYou" | "headline">): string => (needsYou === null || needsYou === headline ? "" : `; needs you: ${needsYou}`);

function closedLine(reads: readonly IssueRead[]): string {
  const count = (status: IssueStatus): number => reads.filter(({ view }) => view.status === status).length;
  return `Closed: ${count("done")} Done, ${count("canceled")} Canceled. Find any issue, open or closed, with issue_search.`;
}

function readyLine(views: readonly IssueView[]): string {
  const ready = views.filter(isReady).map(({ issue }) => issue.id);
  return `Ready: ${ready.length === 0 ? "none" : ready.join(", ")}.`;
}

const blockedText = (related: readonly Related[], lead: string, name: NameOf): string => (related.length === 0 ? "" : `${lead}${relatedText(related, name)}`);

const relatedText = (related: readonly Related[], name: NameOf): string => related.map(({ id, status }) => `${name(id)} (${STATUS_LABELS[status]})`).join(", ");

type NameOf = (issueId: IssueId) => string;

const linksOf = (pluginId: string, { coordinatorId }: Issue): NameOf => (issueId) => issueLinkMarkdown(pluginId, { coordinatorId, issueId });

const byId: NameOf = (issueId) => issueId;

export const filedText = (issue: Issue, blockedBy: readonly Related[], pluginId: string): string =>
  `Filed ${issue.id} (${issue.kind})${issue.parentId === null ? "" : ` as a sub-issue of ${linksOf(pluginId, issue)(issue.parentId)}`} in ${STATUS_LABELS[issue.rest]}${blockedText(blockedBy, ", blocked by ", linksOf(pluginId, issue))}.${reviewerFiledText(issue)}${issue.verifier === null ? "" : ` Its done handoffs are checked on ${executionText(issue.verifier)}.`}${issue.jira === null ? "" : ` ${jiraText(issue.jira)}`} Link: ${linksOf(pluginId, issue)(issue.id)}`;

function reviewerFiledText({ kind, reviewer }: Issue): string {
  if (reviewer === null) return "";
  if (!isVerified(kind)) return ` ${executionText(reviewer)} is its reviewer, though nothing reviews a ${PIPELINES[kind].label.toLowerCase()} issue: it reviews only once the issue is build work.`;
  return ` Its done handoffs are reviewed on ${executionText(reviewer)}.`;
}

const jiraText = ({ key, url }: JiraTicket): string => `Its Jira ticket is ${key}, ${url}: the Board shows it as a badge that opens the link.`;

export const jiraNote = ({ id, jira }: Issue): string => (jira === null ? `${id} has no Jira ticket now.` : jiraText(jira));

export function updatedText(issue: Issue, { note, nowReady, accepted }: { note: string | null; nowReady: readonly IssueId[]; accepted: Accepted | null }, pluginId: string): string {
  const link = linksOf(pluginId, issue);
  const ready = nowReady.length === 0 ? null : `Now ready: ${nowReady.map(link).join(", ")}.`;
  return [`Updated ${issue.id}.`, accepted === null ? null : acceptedText(issue.id, accepted, link), note, ready, `Link: ${link(issue.id)}`].filter((line) => line !== null).join(" ");
}

function acceptedText(issueId: IssueId, { followUpId, holder }: Accepted, link: (id: IssueId) => string): string {
  const stands = `It is accepted as it is, into In review: its pull request stays watched, issues that depend on it stay blocked, and its merge, which is the user's call, makes it Done.`;
  const filed =
    followUpId === null
      ? "It left nothing open to file: no failed criterion, CI failure, must-fix finding or blocking defect, and any other finding a nit, which stays in its feed. No follow-up was filed."
      : `What it was accepted with, whatever failed its last round and the findings its rounds held, is filed as ${link(followUpId)}, top-level in Backlog and depending on ${issueId}: agent_start on it is refused until ${issueId} is Done. It has no done-criteria yet: plan it with issue_update, or cancel it if the user doesn't want it.`;
  const stop = holder === null ? "" : ` ${holder} still holds ${issueId}: stop it with agent_stop, as a done handoff of its would replace the accepted work.`;
  return `${stands} ${filed}${stop}`;
}

export function startText(issueId: Issue["id"], outcome: Exclude<StartOutcome, { kind: "refused" }>): string {
  switch (outcome.kind) {
    case "started": {
      const { agentId, threadId, execution, inherited, blockedBy, after, replaced, withdrawn, carried } = outcome;
      const started = `${replaced === null ? "Started" : `Stopped ${replaced} and started`} ${agentId} on ${issueId} as @thread:${threadId}`;
      const runs = `on ${executionText(execution)}${inherited ? ", your own provider, model and reasoning level" : ""}`;
      const ends = `It ends its work with a handoff, and you are woken when it hands off, fails, waits on the user or stops without one.${startedBlockedText(issueId, blockedBy)}${withdrawnText(withdrawn)}`;
      if (after === null) return `${started}, ${runs}. It works in its own environment on its own branch, and its brief arrived as a message from you. ${ends}`;
      const earlier = `Its first message, from you, holds the issue's plan and every earlier handoff and verdict.${replaced === null ? "" : ` ${replacedText(replaced)}`}`;
      if (carried === null) return `${started}, ${runs}. It starts clean, in its own environment from the default branch. ${earlier} ${ends}`;
      switch (carried.kind) {
        case "joined":
          return `${started} ${joinedText(carried)}, ${runs}. It continues ${carried.from}'s work there: its commits, its uncommitted files and its pull request are ${agentId}'s now. ${earlier} ${ends}`;
        case "cut": {
          const { from, head, pr } = carried;
          const opens = pr === null ? "" : ` ${from}'s ${prName(pr)} stays on its branch, and ${agentId} doesn't push to it.`;
          const checks = head === null ? `No commit of ${from}'s is on record for ${agentId} to check its branch against.` : `${agentId} checks that commit is on its branch before it changes anything, and hands off blocked if it isn't.`;
          return `${started} ${cutText(carried)}, ${runs}. ${checks} Nothing ${from} left uncommitted comes with it; if bb can't cut that branch, its thread fails and you are woken.${opens} ${earlier} ${ends}`;
        }
        default:
          return carried satisfies never;
      }
    }
    case "failed": {
      const { agentId, error, replaced, withdrawn, carried } = outcome;
      const was = replaced === null ? "" : ` ${replaced} was stopped and replaced, and stays so.`;
      return `bb did not start ${agentId}'s thread${carried === null ? "" : ` ${whereFailed(carried)}`}: ${error}.${was} ${issueId} has no agent and rests in Todo: ${retryText(carried)}.${withdrawnText(withdrawn)}`;
    }
    default:
      return outcome satisfies never;
  }
}

function joinedText({ from, placement, branch, pr }: Extract<Carried, { kind: "joined" }>): string {
  return `in ${from}'s ${placementName(placement)}${branch === null ? "" : `, on its branch \`${branch}\``}${pr === null ? "" : `, with ${prName(pr)}`}`;
}

function cutText(carried: Extract<Carried, { kind: "cut" }>): string {
  const { from, placement, head } = carried;
  return `in a new ${placementName(placement)}, on a new branch cut from ${from}'s \`${refOf(carried)}\`${head === null ? "" : ` expecting ${head.slice(0, 7)}`}`;
}

function whereFailed(carried: Carried): string {
  switch (carried.kind) {
    case "joined":
      return `in ${carried.from}'s environment`;
    case "cut":
      return cutText(carried);
    default:
      return carried satisfies never;
  }
}

function retryText(carried: Carried | null): string {
  if (carried === null) return "call agent_start again, or tell the user";
  const clean = `start clean with agent_start and from: "default"`;
  switch (carried.kind) {
    case "joined":
      return `if bb removed ${carried.from}'s environment, ${clean}; otherwise call agent_start again, or tell the user`;
    case "cut":
      return `call agent_start again (without placement, it continues in ${carried.from}'s environment while bb still has it), or ${clean}`;
    default:
      return carried satisfies never;
  }
}

const replacedText = (replaced: string): string =>
  `${replaced}'s thread stays stopped, not archived, which keeps its environment alive until someone archives it.`;

function withdrawnText(withdrawn: readonly Withdrawn[]): string {
  if (withdrawn.length === 0) return "";
  const one = withdrawn.length === 1;
  const to = recipientsText(withdrawn);
  const quoted = withdrawn.map(({ to: agentId, text }) => (to === agentId ? fenced(text) : `To ${agentId}:\n\n${fenced(text)}`));
  return `\n\n${one ? "Your message" : `Your ${withdrawn.length} messages`} to ${to} still waited in bb's queue, so ${one ? "it was" : "they were"} taken back before anything started, and ${to} never got ${one ? "it" : "them"}:\n\n${quoted.join("\n\n")}`;
}

const startedBlockedText = (issueId: IssueId, blockedBy: readonly Related[]): string =>
  blockedBy.length === 0 ? "" : ` ${issueId} is blocked by ${relatedText(blockedBy, byId)}: its agent started anyway, and has nothing of that work but what its brief names.`;

export function stopText(agent: Agent, outcome: StopOutcome): string {
  switch (outcome.kind) {
    case "stopped":
      return `${agent.id} is stopped${outcome.archived ? " and its thread archived" : ""}; it no longer holds ${agent.issueId}. crew_catch_up shows where ${agent.issueId} stands now.`;
    case "already-ended":
      return `${agent.id} had already ended (${outcome.how}); nothing changed.`;
    case "still-running":
      return `Asked ${agent.id} to stop, but its thread ${outcome.why}, so it still holds ${agent.issueId}. Call agent_stop again shortly.`;
    default:
      return outcome satisfies never;
  }
}

export function checkersNote(issue: Issue, changed: Record<"verifier" | "reviewer", boolean>): string | null {
  const notes = [...(changed.verifier ? [verifierText(issue)] : []), ...(changed.reviewer ? [reviewerText(issue)] : [])];
  return notes.length === 0 ? null : notes.join(" ");
}

function verifierText(issue: Issue): string {
  if (!isVerified(issue.kind)) return `${issue.id} has no verifier: nothing verifies a ${PIPELINES[issue.kind].label.toLowerCase()} issue.`;
  return issue.verifier === null
    ? `${issue.id}'s verifier is the plugin's pick again.`
    : `${executionText(issue.verifier)} is now ${issue.id}'s first choice of verifier for its done handoffs, and its final check as a parent, from the next one on: each runs on it when bb lists it where the check runs and no agent whose work it checks ran on it. A check already running keeps its own.`;
}

function reviewerText(issue: Issue): string {
  if (issue.reviewer === null) return `${issue.id}'s reviewer is the plugin's pick again.`;
  const named = executionText(issue.reviewer);
  if (!isVerified(issue.kind)) return `${named} is now ${issue.id}'s reviewer, though nothing reviews a ${PIPELINES[issue.kind].label.toLowerCase()} issue: it reviews only once the issue is build work.`;
  return `${named} now reviews ${issue.id}'s done handoffs from the next one on, whatever its agent and verifier run on. Where bb can't run it when a review comes, no review is had, and the verdict says why, with what bb can run there. A review already running keeps its own.`;
}

export function issueText(
  { view, threadId, branch }: IssueRead,
  relations: Relations,
  agents: readonly Agent[],
  record: { handed: readonly Handed[]; finalChecks: readonly FinalCheck[] },
  decisions: readonly IssueDecision[],
  comments: readonly Comment[],
  output: string | null,
  lookups: Pick<Lookups, "agents">,
  pluginId: string,
): string {
  const { issue } = view;
  const answer =
    output === null
      ? "No answer yet."
      : output.length <= OUTPUT_BUDGET_CHARS
        ? output.trim()
        : `${output.slice(0, OUTPUT_BUDGET_CHARS)}\n\n[Cut here: it has ${output.length} characters. Read the rest in its thread.]`;
  return [
    `## ${issue.id}: ${issue.title}`,
    `${PIPELINES[issue.kind].label}. ${sentence(`${STATUS_LABELS[view.status]}: ${headlineText(view)}`)}${view.needsYou === null ? "" : " Needs you."}${blockedText(view.blockedBy, " Blocked by ", linksOf(pluginId, issue))}${view.blockedBy.length === 0 ? "" : "."} Thread: ${threadLink(threadId)}${branch === null ? "" : `, branch \`${branch}\``}. Link: ${linksOf(pluginId, issue)(issue.id)}`,
    ...(checkOnRecordInFlight(record.handed) ? [IN_FLIGHT] : []),
    `### What it is about\n\n${issue.description.trim()}`,
    `### Brief\n\n${issue.brief?.trim() ?? "None yet."}`,
    criteriaText(issue),
    `### Decisions\n\n${decisions.length === 0 ? "None yet. Record one with issue_update's decision." : decisionsText(decisions)}`,
    `### Relations\n\n${relationsText(relations, linksOf(pluginId, issue))}`,
    `### Review and verification\n\n${checkersLines(issue)}`,
    `### Jira ticket\n\n${issue.jira === null ? "None. Set one with issue_update's jira when the work comes from a Jira ticket." : `${issue.jira.key}: ${issue.jira.url}`}`,
    `### Agents\n\n${agents.length === 0 ? "None started." : agents.map((agent) => agentLine(agent, threadId)).join("\n")}`,
    `### Its record\n\n${record.handed.length === 0 ? "No handoff yet." : record.handed.map((handed) => `#### ${handed.handoff.agentId}'s handoff\n\n${handoffText(handed, lookups)}`).join("\n\n")}`,
    ...(record.finalChecks.length === 0 ? [] : [`### Its final checks\n\n${record.finalChecks.map((check) => `#### ${new Date(check.at).toISOString()}\n\n${finalCheckText(check, lookups)}`).join("\n\n")}`]),
    `### Comments\n\n${commentsText(comments)}`,
    `### Its agent's latest answer\n\n${answer}`,
  ].join("\n\n");
}

const IN_FLIGHT =
  "A check on its record is in flight: its verdict is still to come or to settle, or it waits for CI (see Its record). Message its agent only once it has settled: a message cuts across it.";

function criteriaText({ kind, doneCriteria }: Issue): string {
  const verified = isVerified(kind);
  const numbered = doneCriteria.map((criterion, i) => `${i + 1}. ${criterion}`).join("\n");
  return `### ${verified ? "Done when" : "Questions"}\n\n${doneCriteria.length > 0 ? numbered : verified ? "No criteria yet." : "None."}`;
}

function relationsText({ parent, subIssues, dependsOn, blocks }: Relations, name: NameOf): string {
  return [
    `Parent: ${parent === null ? "none" : relatedText([parent], name)}.`,
    `Sub-issues: ${subIssues.length === 0 ? "none" : relatedText(subIssues, name)}.`,
    `Depends on: ${dependsOn.length === 0 ? "nothing" : relatedText(dependsOn, name)}.`,
    `Blocks: ${blocks.length === 0 ? "nothing" : relatedText(blocks, name)}.`,
  ].join("\n");
}

function checkersLines({ kind, verifier, reviewer }: Issue): string {
  if (!isVerified(kind)) {
    const label = PIPELINES[kind].label.toLowerCase();
    return reviewer === null ? `None: nothing reviews or verifies a ${label} issue.` : `Reviewer: named: ${executionText(reviewer)}, though nothing reviews or verifies a ${label} issue.`;
  }
  return [
    `Reviewer: ${reviewer === null ? "none named: the plugin picks one independent of its agent and its verifier." : `named: ${executionText(reviewer)}.`}`,
    `Verifier: ${verifier === null ? "none named: the plugin picks one independent of its agent." : `named: ${executionText(verifier)}.`}`,
  ].join("\n");
}

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

function agentLine(agent: Agent, liveThreadId: string | null): string {
  const thread = agent.threadId === liveThreadId ? `, ${threadLink(liveThreadId)}` : "";
  const state = agent.ended === null ? "holds it" : `${agent.ended.how}`;
  return `- ${agent.id}, ${state}, on ${executionText(agent.execution)}${thread}`;
}
