// What the issue and agent tools say to the regional manager. An issue is always named by its id
// and an agent by its id, with a link to its thread, so the manager can both act on them and point
// the user at them; issue_create, issue_update and issue_read also give each issue's link, which the
// manager names it to the user by (model/issue/link), and the catch-up gives the link's form once.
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

/** The most of an agent's latest answer issue_read returns. */
const OUTPUT_BUDGET_CHARS = 12_000;

const threadLink = (threadId: string | null): string => (threadId === null ? "no thread" : `@thread:${threadId}`);

/**
 * The board section of a catch-up: the form of an issue's link once, then the open work, every
 * issue not Done or Canceled in its lane, each open sub-issue under its parent's row, then how many
 * issues are closed and the ready ones; or why it couldn't be read. A closed issue that still waits
 * on the user stays under Needs you, and an open sub-issue of a closed parent sits in its own lane.
 *
 * why open work only: a catch-up is read every turn, and closed work grew it by ~360 characters an
 * issue. Closed issues are found when they matter, with issue_search.
 */
export function boardText(reads: readonly IssueRead[] | { error: string }, pluginId: string): string {
  if ("error" in reads) return `## Board\n\nCould not read your agents' threads from bb: ${reads.error}. Call crew_catch_up again before relying on any issue's status.`;
  if (reads.length === 0) return "## Board\n\nNo issues yet. File one with issue_create.";
  const listed = reads.filter(({ view }) => !isClosed(view.status) || view.needsYou !== null);
  const ids = new Set(listed.map(({ view }) => view.issue.id));
  // why a sub-issue whose parent isn't listed is placed as top-level: its closed parent has no row to sit under, so it sits in its own lane, its row naming the parent.
  const placed = listed.map((read) => ({ ...read, id: read.view.issue.id, parentId: listedParent(read, ids), status: read.view.status, needsYou: read.view.needsYou }));
  const lanes = boardGroups([], placed, { showEmpty: false }).flatMap(({ lane, rows }) => {
    // why no canceled sub-issue's own row: it is closed and counted; one a question waits on is under Needs you.
    const listed = rows.filter(({ kind }) => kind !== "canceled-sub-issue");
    return listed.length === 0 ? [] : [[`### ${LANE_LABELS[lane]} (${listed.length})`, ...listed.flatMap(laneLines)].join("\n")];
  });
  return ["## Board", linkForm(reads[0].view.issue, pluginId), ...lanes, closedLine(reads), readyLine(reads.map(({ view }) => view))].join("\n\n");
}

/** The issue's parent when the catch-up lists it (`listed`); null when it has none or the parent is closed and waits on nobody. */
const listedParent = ({ view }: IssueRead, listed: ReadonlySet<IssueId>): IssueId | null => (view.issue.parentId !== null && listed.has(view.issue.parentId) ? view.issue.parentId : null);

/** How to link any issue, shown once with a real one. why not a link per row: it was ~110 characters a row, the same path each time but for the id. */
const linkForm = (issue: Issue, pluginId: string): string => `Name an issue to the user by its link: ${linksOf(pluginId, issue)(issue.id)} for ${issue.id}, the same with any other id.`;

/** A row's lines in its lane: an issue's, each of its sub-issues indented under it; a sub-issue apart from its parent names it. why no question on no issue: catch-up lists every waiting question in its own section. */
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

/**
 * One issue on one line: id, title, kind, who holds it (a live agent with its thread, an ended one
 * with how it ended), its headline, what it waits on the user for, and what blocks it and what it
 * blocks, by id. A sub-issue's row names its status, since it sits in its parent's lane, and, apart
 * from its parent, its parent's id.
 *
 * why no link and no branch: the link's form is given once above the lanes, and issue_read gives
 * the branch. why no headline on an issue no agent ever held, outside Needs you: it only repeats its
 * lane ("Not planned", "Not started").
 */
function rowLine({ view, agent, threadId }: IssueRead, at: "top" | "indented" | "apart"): string {
  const { issue } = view;
  const status = at === "top" ? "" : `; ${STATUS_LABELS[view.status]}`;
  const under = at === "apart" ? `, under ${issue.parentId}` : "";
  const held = view.subIssues !== null ? "; parent" : agent === null ? "" : `; ${agent.id}${agent.ended === null ? `, ${threadLink(threadId)}` : ` (${agent.ended.how})`}`;
  const headline = view.subIssues === null && agent === null && view.needsYou === null ? "" : `: ${headlineText(view)}`;
  return `- ${issue.id} "${issue.title}" (${PIPELINES[issue.kind].label}${status}${held}${under})${headline}${askText(view)}${blockedText(view.blockedBy, "; blocked by ", byId)}${blockedText(view.blocks, "; blocks ", byId)}`;
}

/** What the issue waits on the user for, as its Needs you line on the board says it, when its headline doesn't already: its question, or its cap leading its reason. */
const askText = ({ needsYou, headline }: Pick<IssueView, "needsYou" | "headline">): string => (needsYou === null || needsYou === headline ? "" : `; needs you: ${needsYou}`);

/** How many issues are closed, sub-issues included, and where to find them. */
function closedLine(reads: readonly IssueRead[]): string {
  const count = (status: IssueStatus): number => reads.filter(({ view }) => view.status === status).length;
  return `Closed: ${count("done")} Done, ${count("canceled")} Canceled. Find any issue, open or closed, with issue_search.`;
}

/** The ready issues (relations.ts isReady), by id. why no explanation: the rules say what ready means. */
function readyLine(views: readonly IssueView[]): string {
  const ready = views.filter(isReady).map(({ issue }) => issue.id);
  return `Ready: ${ready.length === 0 ? "none" : ready.join(", ")}.`;
}

/** The issues as `BBP-2 (Todo), BBP-4 (In progress)`, each named by `name`, after `lead`; nothing when there are none. */
const blockedText = (related: readonly Related[], lead: string, name: NameOf): string => (related.length === 0 ? "" : `${lead}${relatedText(related, name)}`);

const relatedText = (related: readonly Related[], name: NameOf): string => related.map(({ id, status }) => `${name(id)} (${STATUS_LABELS[status]})`).join(", ");

/** How a text names an issue: by its id, or by its link. */
type NameOf = (issueId: IssueId) => string;

/** Names `issue`'s manager's issues by their links, as the manager names them to the user, under the id bb gave the plugin. */
const linksOf = (pluginId: string, { coordinatorId }: Issue): NameOf => (issueId) => issueLinkMarkdown(pluginId, { coordinatorId, issueId });

const byId: NameOf = (issueId) => issueId;

/** What issue_create says it filed, what blocks it as it is filed, and its link. */
export const filedText = (issue: Issue, blockedBy: readonly Related[], pluginId: string): string =>
  `Filed ${issue.id} (${issue.kind})${issue.parentId === null ? "" : ` as a sub-issue of ${linksOf(pluginId, issue)(issue.parentId)}`} in ${STATUS_LABELS[issue.rest]}${blockedText(blockedBy, ", blocked by ", linksOf(pluginId, issue))}.${reviewerFiledText(issue)}${issue.verifier === null ? "" : ` Its done handoffs are checked on ${executionText(issue.verifier)}.`}${issue.jira === null ? "" : ` ${jiraText(issue.jira)}`} Link: ${linksOf(pluginId, issue)(issue.id)}`;

/** What issue_create says of the reviewer named on what it filed: "" with none named. */
function reviewerFiledText({ kind, reviewer }: Issue): string {
  if (reviewer === null) return "";
  if (!isVerified(kind)) return ` ${executionText(reviewer)} is its reviewer, though nothing reviews a ${PIPELINES[kind].label.toLowerCase()} issue: it reviews only once the issue is build work.`;
  return ` Its done handoffs are reviewed on ${executionText(reviewer)}.`;
}

/** The Jira ticket an issue was started from, as the tools name it: its key and its link. */
const jiraText = ({ key, url }: JiraTicket): string => `Its Jira ticket is ${key}, ${url}: the Board shows it as a badge that opens the link.`;

/** What an update that set or dropped the issue's Jira ticket says of it. */
export const jiraNote = ({ id, jira }: Issue): string => (jira === null ? `${id} has no Jira ticket now.` : jiraText(jira));

/** What issue_update says it did: anything its change implies, the issues it made ready, by their links, and its own link. */
export function updatedText(issue: Issue, { note, nowReady, accepted }: { note: string | null; nowReady: readonly IssueId[]; accepted: Accepted | null }, pluginId: string): string {
  const link = linksOf(pluginId, issue);
  const ready = nowReady.length === 0 ? null : `Now ready: ${nowReady.map(link).join(", ")}.`;
  return [`Updated ${issue.id}.`, accepted === null ? null : acceptedText(issue.id, accepted, link), note, ready, `Link: ${link(issue.id)}`].filter((line) => line !== null).join(" ");
}

/**
 * What an accept into In review did: where the issue stands until its merge, the follow-up it
 * filed, or that it left nothing open to file, and, when an agent still holds the issue, that the
 * manager stops it. why stop it: a done handoff of its would replace the accepted one.
 */
function acceptedText(issueId: IssueId, { followUpId, holder }: Accepted, link: (id: IssueId) => string): string {
  const stands = `It is accepted as it is, into In review: its pull request stays watched, issues that depend on it stay blocked, and its merge, which is the user's call, makes it Done.`;
  const filed =
    followUpId === null
      ? "It left nothing open to file: no failed criterion, CI failure, must-fix finding or blocking defect, and any other finding a nit, which stays in its feed. No follow-up was filed."
      : `What it was accepted with, whatever failed its last round and the findings its rounds held, is filed as ${link(followUpId)}, top-level in Backlog and depending on ${issueId}: agent_start on it is refused until ${issueId} is Done. It has no done-criteria yet: plan it with issue_update, or cancel it if the user doesn't want it.`;
  const stop = holder === null ? "" : ` ${holder} still holds ${issueId}: stop it with agent_stop, as a done handoff of its would replace the accepted work.`;
  return `${stands} ${filed}${stop}`;
}

/** What agent_start did. */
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
          // why a check, and the failure: bb cuts the branch after it answers the spawn, so the ref may have moved by then, and a base it can't resolve fails the thread then (bb-facts P2a).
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

/** Where a joined agent works, in words: `in a1's worktree, on its branch `x`, with PR #44` (or `MR !44`). */
function joinedText({ from, placement, branch, pr }: Extract<Carried, { kind: "joined" }>): string {
  return `in ${from}'s ${placementName(placement)}${branch === null ? "" : `, on its branch \`${branch}\``}${pr === null ? "" : `, with ${prName(pr)}`}`;
}

/** Where a cut agent works, in words: `in a new worktree, on a new branch cut from a1's `origin/x` expecting 4be0a17`. */
function cutText(carried: Extract<Carried, { kind: "cut" }>): string {
  const { from, placement, head } = carried;
  return `in a new ${placementName(placement)}, on a new branch cut from ${from}'s \`${refOf(carried)}\`${head === null ? "" : ` expecting ${head.slice(0, 7)}`}`;
}

/** Where bb was to start the agent whose thread it refused, in words. */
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

/** What to do after bb refused a new agent's thread. */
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

/** What becomes of a replaced agent's thread: the plugin never archives it. */
const replacedText = (replaced: string): string =>
  `${replaced}'s thread stays stopped, not archived, which keeps its environment alive until someone archives it.`;

/**
 * Your messages to the issue's agents that the start took back from bb's queue, which they never
 * got, quoted, each under the agent it was to when they were to more than one ("" when none).
 */
function withdrawnText(withdrawn: readonly Withdrawn[]): string {
  if (withdrawn.length === 0) return "";
  const one = withdrawn.length === 1;
  const to = recipientsText(withdrawn);
  const quoted = withdrawn.map(({ to: agentId, text }) => (to === agentId ? fenced(text) : `To ${agentId}:\n\n${fenced(text)}`));
  return `\n\n${one ? "Your message" : `Your ${withdrawn.length} messages`} to ${to} still waited in bb's queue, so ${one ? "it was" : "they were"} taken back before anything started, and ${to} never got ${one ? "it" : "them"}:\n\n${quoted.join("\n\n")}`;
}

/** What a start on a blocked issue adds: it started anyway, with nothing of what blocks it. */
const startedBlockedText = (issueId: IssueId, blockedBy: readonly Related[]): string =>
  blockedBy.length === 0 ? "" : ` ${issueId} is blocked by ${relatedText(blockedBy, byId)}: its agent started anyway, and has nothing of that work but what its brief names.`;

/** What agent_stop did. */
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

/** What the verifier or reviewer change an update made (`changed`) applies to, one sentence each; null when it changed neither. */
export function checkersNote(issue: Issue, changed: Record<"verifier" | "reviewer", boolean>): string | null {
  const notes = [...(changed.verifier ? [verifierText(issue)] : []), ...(changed.reviewer ? [reviewerText(issue)] : [])];
  return notes.length === 0 ? null : notes.join(" ");
}

/** What a verifier named on an issue applies to, as the first choice (verifier-model.ts): nothing on a kind nothing verifies. */
function verifierText(issue: Issue): string {
  if (!isVerified(issue.kind)) return `${issue.id} has no verifier: nothing verifies a ${PIPELINES[issue.kind].label.toLowerCase()} issue.`;
  return issue.verifier === null
    ? `${issue.id}'s verifier is the plugin's pick again.`
    : `${executionText(issue.verifier)} is now ${issue.id}'s first choice of verifier for its done handoffs, and its final check as a parent, from the next one on: each runs on it when bb lists it where the check runs and no agent whose work it checks ran on it. A check already running keeps its own.`;
}

/** What a reviewer named on an issue applies to (review.ts reviewerExecution): on a kind nothing reviews, nothing until it is one that is. */
function reviewerText(issue: Issue): string {
  if (issue.reviewer === null) return `${issue.id}'s reviewer is the plugin's pick again.`;
  const named = executionText(issue.reviewer);
  if (!isVerified(issue.kind)) return `${named} is now ${issue.id}'s reviewer, though nothing reviews a ${PIPELINES[issue.kind].label.toLowerCase()} issue: it reviews only once the issue is build work.`;
  return `${named} now reviews ${issue.id}'s done handoffs from the next one on, whatever its agent and verifier run on. Where bb can't run it when a review comes, no review is had, and the verdict says why, with what bb can run there. A review already running keeps its own.`;
}

/**
 * An issue whole: its status and why, what blocks it, its plan, its decisions, its relations, the
 * reviewer and verifier named, its Jira ticket, each agent with what it runs on, every handoff of every agent with its verdict, a
 * build parent's final checks, oldest first, whether a check on its record is in flight, its
 * comments whole, and its agent's latest answer (null: none).
 */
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

/** The criteria under their heading: a verified kind's are done-criteria, any other's the questions its report answers. */
function criteriaText({ kind, doneCriteria }: Issue): string {
  const verified = isVerified(kind);
  const numbered = doneCriteria.map((criterion, i) => `${i + 1}. ${criterion}`).join("\n");
  return `### ${verified ? "Done when" : "Questions"}\n\n${doneCriteria.length > 0 ? numbered : verified ? "No criteria yet." : "None."}`;
}

/** Its parent and sub-issues, what it depends on and what it blocks, each named by `name`, with its status. */
function relationsText({ parent, subIssues, dependsOn, blocks }: Relations, name: NameOf): string {
  return [
    `Parent: ${parent === null ? "none" : relatedText([parent], name)}.`,
    `Sub-issues: ${subIssues.length === 0 ? "none" : relatedText(subIssues, name)}.`,
    `Depends on: ${dependsOn.length === 0 ? "nothing" : relatedText(dependsOn, name)}.`,
    `Blocks: ${blocks.length === 0 ? "nothing" : relatedText(blocks, name)}.`,
  ].join("\n");
}

/** Who reviews and who verifies its done handoffs. */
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

/** The text as a sentence: with a full stop, unless an agent's summary ending it already has one. */
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

function agentLine(agent: Agent, liveThreadId: string | null): string {
  const thread = agent.threadId === liveThreadId ? `, ${threadLink(liveThreadId)}` : "";
  const state = agent.ended === null ? "holds it" : `${agent.ended.how}`;
  return `- ${agent.id}, ${state}, on ${executionText(agent.execution)}${thread}`;
}
