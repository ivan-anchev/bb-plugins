// What crew_catch_up and issue_read say about events, handoffs, reminders and decisions:
// everything, whole, however long. This is where an agent's own words, a verifier's, and the user's
// answers reach the regional manager, as a tool result, each marked as whose they are.
import { sameModel } from "../../model/agent/execution.ts";
import { issueBranch, type Agent } from "../../model/agent/agent.ts";
import { answerOf, labelsOf, quotedLabels, type Decision, type DecisionId } from "../../model/decision.ts";
import { CHAT_RULES, THREAD_RULES } from "../../model/chat/chat-rules.ts";
import { compactAtText } from "../../model/compaction/compact-at.ts";
import type { CommentId } from "../../model/feed/comment-id.ts";
import { firstLine, type Comment } from "../../model/feed/comment.ts";
import type { Handoff, HandoffId, Handed } from "../../model/agent/handoff.ts";
import { attachmentsText } from "../../model/attachment.ts";
import type { StoredEvent } from "../../model/inbox/inbox-event.ts";
import { filesText } from "../../model/inbox/own-tree.ts";
import { askedOf, checkedOf, errandEnd, failedVerification, issueName, titled } from "../../model/inbox/wake-text.ts";
import type { IssueId } from "../../model/issue/issue.ts";
import { isClosed } from "../../model/issue/relations.ts";
import { latestChecked, STATUS_LABELS, type IssueStatus, type IssueView } from "../../model/issue/status.ts";
import type { MemoryFile } from "../../model/memory-file.ts";
import { intervalText, type Reminder } from "../../model/reminder.ts";
import { checkedAgents, type Check, type CheckId, type FinalCheck } from "../../model/verdict/check.ts";
import { checkoutText, worktreeText } from "../../model/verdict/checkout.ts";
import { capChoice, choiceText } from "../../model/verdict/rounds/cap-choice.ts";
import { askedQuestion, askedText, capMovesText, isCapQuestion, unansweredCapQuestion, type CapQuestion } from "../../model/verdict/rounds/cap.ts";
import { checkNamesText, FORGE, PR_CHANGE_WORDS, prName, prRef, type CiVerdict, type PrSnapshot } from "../../model/verdict/pr.ts";
import { defectText, findingText, holds, triageText, type Review, type Triaged } from "../../model/verdict/review.ts";
import { acceptableAsIs, checkInFlight, type PrOfBranch, ciVerdictOf, failurePhrases, failureReasons, heldFindings, mayHaveReachedAgent, outcome, verifierFindingText, type Verdict } from "../../model/verdict/verdict.ts";
import { onlyNits, unfiledAtMerge } from "../../model/verdict/rounds/follow-up.ts";
import { reportFileOf } from "../memory/report-file.ts";

/** What the texts look up, all within one regional manager. */
export type Lookups = {
  /** Each issue's title, as the regional manager gave it. */
  titles: ReadonlyMap<IssueId, string>;
  handoff(id: HandoffId): Handed | null;
  check(id: CheckId): Check | null;
  /** Every agent of the regional manager. */
  agents(): readonly Agent[];
  decision(id: DecisionId): Decision | null;
  comment(id: CommentId): Comment | null;
  /** Every handoff on the issue's record, each with its check, oldest first. */
  record(id: IssueId): readonly Handed[];
  /** The issue's view, as the board in the same catch-up places it; null when bb's thread list couldn't be read. */
  view(id: IssueId): IssueView | null;
  /** The questions the plugin put to the user at the issue's cap, in the order asked, as they stand now. */
  capQuestions(id: IssueId): readonly CapQuestion[];
  /** A branch's pull request as the PR watch last read it (null: none read), which a check's eligibility to be accepted reads (verdict.ts checkedPr). */
  prOf: PrOfBranch;
  /** Whether the same catch-up shows the memory file whole (memory-text.ts catchUpText). */
  shown(file: MemoryFile): boolean;
};

/** The updates section of a catch-up: every event it returned, oldest first. */
export function updatesText(events: readonly StoredEvent[], lookups: Lookups): string {
  if (events.length === 0) return "## Updates\n\nNothing new since your last catch-up.";
  const count = events.length === 1 ? "1 update" : `${events.length} updates`;
  return [`## Updates\n\n${count} since your last catch-up, oldest first.`, ...events.map((stored) => eventText(stored, lookups))].join("\n\n");
}

/** The chat-switched update: the rules for reaching the user that hold until the manager's next session, whose instructions say them (roles.ts). */
const chatSwitchedText = (on: boolean, when: string): string =>
  on
    ? `### The user gave you a chat\n\n${when} From now on the user talks to you in a chat of its own. This thread becomes your work thread, where your history stays: the user can open it from the chat, but nothing you write here reaches the chat. Your words reach them only through crew_reply. Until your next session, these rules add "How you reach the user" to your instructions and replace "How you write to the user":\n\n${CHAT_RULES}`
    : `### The user closed your chat\n\n${when} From now on the user reads this thread again, as before they had a chat: what you write here reaches them, and crew_reply is refused. Any news of yours that waited in the chat was posted there as it closed, and the chat is archived: say again here only what they still have to act on. Until your next session, these rules replace "How you reach the user" and "How you write to the user" in your instructions:\n\n${THREAD_RULES}`;

function eventText({ event, at }: StoredEvent, lookups: Lookups): string {
  const { titles, decision } = lookups;
  const when = `At ${new Date(at).toISOString()}.`;
  if (event.kind === "memory-edited") return `### The user edited ${event.file}\n\n${when} ${lookups.shown(event.file) ? `Its text, as it is now, is under ${event.file} below.` : `This catch-up doesn't hold its text, to stay short: read it with crew_memory_read.`} Merge into it before you write that file again.`;
  if (event.kind === "verification-toggled") {
    return event.verify
      ? `### The user turned verification on\n\n${when} Build issues' done handoffs made from now on get an independent verifier, and reach you with its verdict. A research issue's is never verified.`
      : `### The user turned verification off\n\n${when} Done handoffs made from now on reach you unverified: read their evidence before you call the work done.`;
  }
  if (event.kind === "chat-switched") return chatSwitchedText(event.on, when);
  if (event.kind === "compact-at-changed") return `### The user set your context to be compacted at ${compactAtText(event.compactAt)}\n\n${when}`;
  if (event.kind === "reminder") {
    const repeats = event.everyMs === null ? "It was a one-off, so it is gone." : `It repeats every ${intervalText(event.everyMs)}; Reminders below says when it is next due.`;
    return `### Your reminder ${event.reminderId}: ${event.note}\n\n${when} It was due at ${new Date(event.dueAt).toISOString()}. ${repeats}`;
  }
  if (event.kind === "decision-answered") return answeredText(askedOf(decision(event.decisionId)), when, lookups);
  if (event.kind === "coordinator-edited-files") return `### Your own environment has ${filesText(event.fileCount)} changed\n\n${when} ${MOVE_TO_AN_AGENT}`;
  if (event.kind === "coordinator-tree-clean") return `### Your own environment is clean again\n\n${when} Your turn ended with no changed files in your working tree, so the warning is gone from the board.`;
  if (event.kind === "checked") {
    const check = checkedOf(lookups.check(event.checkId));
    const { subject } = check;
    switch (subject.kind) {
      case "handoff": {
        const handed = handedOf(subject.handoffId, lookups);
        const yours = outcome(check.verdict) === "fail" ? `\n\n${fixRoundNote(check.verdict)}${failedNextStep(check, event.asked, lookups)}` : passedLine(check, titles);
        return `### ${issueName(event.issueId, titles, subject.agentId)} handed off: done\n\n${when} Its report, in its own words:\n\n${handoffText(handed, lookups)}${yours}`;
      }
      case "final":
        return `### ${titled(event.issueId, titles)} final check\n\n${when} ${finalCheckText({ ...check, subject }, lookups)}\n\n${finalNextStep({ ...check, subject }, lookups.view(event.issueId))}${passedLine(check, titles)}`;
      default:
        return subject satisfies never;
    }
  }
  if (event.kind === "unblocked") {
    return `### ${titled(event.issueId, titles)} is unblocked: ${event.by} ${event.closedAs}\n\n${when} ${event.by} was the last open issue blocking ${event.issueId}, as its own dependency or its parent's. Nothing of ${event.by} reaches ${event.issueId} on its own: what its agent needs from it, such as a report's file, goes in its brief or a message to its agent. The board below says where ${event.issueId} stands now.`;
  }
  if (event.kind === "comment-to-you") {
    const comment = commentOf(event.commentId, lookups);
    return `### The user commented on ${titled(event.issueId, titles)}: ${comment.id}\n\n${when}${answers(comment, lookups)} In their own words:\n\n${comment.text}\n\n${commentNextStep(comment, lookups.view(event.issueId), checkOnRecordInFlight(lookups.record(event.issueId)), lockOf(event.issueId, lookups))}`;
  }
  const on = issueName(event.issueId, titles, event.agentId);
  switch (event.kind) {
    case "comment": {
      const comment = commentOf(event.commentId, lookups);
      return `### ${on} commented: ${comment.id}\n\n${when}${answers(comment, lookups)} In its own words:\n\n${comment.text}`;
    }
    case "handoff": {
      const handed = handedOf(event.handoffId, lookups);
      return `### ${on} handed off: ${handed.handoff.status}\n\n${when} Its report, in its own words:\n\n${handoffText(handed, lookups)}`;
    }
    case "sent-back": {
      const check = checkedOf(lookups.check(event.checkId));
      const { subject } = check;
      // why throw: only a handoff's verdict goes back to an agent.
      if (subject.kind !== "handoff") throw new Error(`The check ${event.checkId} sent back judges no handoff.`);
      const offer = acceptOffer(check, lookups);
      const instead = offer === null ? "" : offer.kind === "offer" ? ` Or, to take it as it is instead: ${acceptMove(event.issueId)} Then stop ${event.agentId} with agent_stop, as a done handoff of its would replace the accepted work.` : ` ${offer.why}`;
      return `### ${on} handed off: done, ${failedVerification(check)}, findings sent back to it\n\n${when} The plugin sent the verifier's findings to ${event.agentId} as its automatic fix round ${event.round}. Nothing to do yet: it fixes them and hands off again, and a new verifier checks that. If that fails too, it comes to you.${instead} Its report, in its own words:\n\n${handoffText(handedOf(subject.handoffId, lookups), lookups)}`;
    }
    case "idle-without-handoff":
      return `### ${on} ended its turn without a handoff\n\n${when} ${voidedText(event.voided)}${answerText(event.lastAnswer)}`;
    case "answered": {
      const standing = `the commit of its done handoff checked out on a clean tree, so that handoff still stands: ${event.issueId}'s status and its check are as they were.`;
      if (event.lastAnswer === null) return `### ${on} ${errandEnd(null)}\n\n${when} bb holds no answer of its for that turn, as when a turn is stopped before the agent answers. It ended that turn with ${standing}`;
      return `### ${on} ${errandEnd(event.lastAnswer)}\n\n${when} It ended the turn your message started with ${standing} ${answerText(event.lastAnswer)}`;
    }
    case "failed":
      return `### ${on} failed\n\n${when} ${event.error === null ? "bb gave no error message." : `bb's error:\n\n${event.error.trim()}`} Read the issue with issue_read before deciding what to do.`;
    case "needs-input":
      return `### ${on} is waiting on the user in its thread\n\n${when} Only the user can answer it there; tell them in your reply. It asks, in its own words:\n\n${event.question.trim()}`;
    case "pr": {
      const unfiled = event.changes.includes("merged") ? unfiledLine(lookups.record(event.issueId)) : "";
      return `### ${on} ${prName(event.pr)}: ${event.changes.map((change) => PR_CHANGE_WORDS[change]).join(", ")}\n\n${when} ${prText(event.pr)} A done handoff's verdict that waits for CI settles on its own; you hear of it then.${unfiled}`;
    }
    case "returned-to-todo":
      return `### ${on} returned to Todo\n\n${when} ${event.agentId} was ${event.how} before its work reached Reviewing, Verifying, In review or Done, so ${event.issueId} rests in Todo with no agent. ${restingNextStep(event.issueId, lookups)}`;
    default:
      return event satisfies never;
  }
}

/**
 * What the turn's end did to a done handoff that stood (`voided`, null: none stood), in sentences
 * that lead its update: why it no longer stands, and what follows.
 */
const voidedText = (voided: string | null): string =>
  voided === null ? "" : `Its done handoff no longer stands: ${voided}. Its check, if one was still to come, was dropped; it needs a new done handoff, which is checked afresh. `;

/** An agent's last answer, whole, as an update quotes it. */
const answerText = (lastAnswer: string | null): string => (lastAnswer === null ? "It gave no answer." : `Its last answer, in its own words:\n\n${lastAnswer.trim()}`);

/** The comment an event names. why throw: its event is inserted with it, in one transaction. */
function commentOf(id: CommentId, { comment }: Lookups): Comment {
  const found = comment(id);
  if (found === null) throw new Error(`The comment ${id} is missing.`);
  return found;
}

/** What a comment answers, as " It answers m1, the user's: <its first line>"; nothing when it answers none. */
function answers({ replyTo }: Comment, lookups: Lookups): string {
  if (replyTo === null) return "";
  const { author, text } = commentOf(replyTo, lookups);
  return ` It answers ${replyTo}, ${whose(author)}: "${firstLine(text)}".`;
}

function whose(author: Comment["author"]): string {
  switch (author.kind) {
    case "user":
      return "the user's";
    case "manager":
      return "yours";
    case "agent":
      return `${author.agentId}'s`;
    default:
      return author satisfies never;
  }
}

/**
 * Whether a check of a handoff on the issue's record is in flight (checkInFlight): its verdict is
 * still to come or to settle, or it waits for CI. A message to the issue's agent cuts across such a
 * check, so the regional manager relays nothing to it meanwhile.
 */
export const checkOnRecordInFlight = (record: readonly Handed[]): boolean => record.some(({ check }) => check !== null && checkInFlight(check));

/**
 * What the regional manager does with the user's comment, by where its issue stands now (`view`, as
 * the board in the same catch-up places it; null: bb's thread list couldn't be read) and whether a
 * check on its record is in flight (`inFlight`). why the check, not only the status: its record says
 * what is in flight, whatever the status reads.
 */
function commentNextStep({ id, issueId }: Comment, view: IssueView | null, inFlight: boolean, lock: CapQuestion | null): string {
  const answer = `Reply on the issue with issue_comment (issue "${issueId}", replyTo "${id}"), record what it decides with issue_update (id "${issueId}", decision)`;
  // why first: while the cap question locks the issue, relaying to an agent or starting one is refused.
  if (lock !== null) return `${answer}. Don't relay it to an agent or start one: ${issueId} failed verification ${lock.cap} times and the plugin asked the user (${lock.id}), so until they answer, agent_start and agent_message on ${issueId} are refused. If their comment bears on that question, point them at ${lock.id} in ${issueId}'s feed in your reply.`;
  // why issue_read, not another catch-up: this update comes only once, and the plugin's own record of the issue doesn't need bb's thread list.
  if (view === null) return `${answer}. Where ${issueId} stands, and whether an agent holds it, couldn't be read with the board${inFlight ? `, but a check on its record is in flight, so don't relay it to an agent now` : ""}. ${RELAY_WAIT}`;
  const now = `${issueId} is ${STATUS_LABELS[view.status]} now`;
  // why first: a parent never has an agent, so its work is its sub-issues'. Their agents can comment only on their own issue, so the answer comes back through the manager.
  if (view.subIssues !== null) return `${answer}, or put it in the brief of the sub-issue it concerns. An agent already on that sub-issue gets it only as a relay with agent_message, quoting their words. ${RELAY_WAIT} It can't comment on ${issueId}: ask it to answer with issue_comment on its own sub-issue, and once its answer reaches you, reply to the user on ${issueId} with issue_comment (replyTo "${id}"). ${now}; a parent has no agent of its own.`;
  // why: agent_start refuses a closed issue.
  if (view.status === "done" || view.status === "canceled") return `${answer}, or file what it asks for as a new issue with issue_create. ${now}, so no agent can start on it.`;
  if (view.holder === null) return `${answer}, or put it in the brief of the agent you start on it. ${now}, and no agent holds it.`;
  const agent = view.holder.id;
  const relay = `relay it to ${agent} with agent_message, quoting their words and naming ${id}, so it can answer on the issue`;
  if (inFlight) return `Nothing reaches ${agent} on its own: the user's comments come to you. ${answer}. Don't relay it to ${agent} now: a check of its handoff is in flight, and a message cuts across it. Only if it concerns ${agent}'s work, ${relay}, once that check has settled. ${RELAY_WAIT} ${now}, while its check is in flight.`;
  return `Nothing reaches ${agent} on its own: the user's comments come to you. ${answer}, or, when it concerns ${agent}'s work, ${relay}. ${RELAY_WAIT} ${now}.`;
}

/** When a relay must wait, the fresh read that tells, and how a relay that waits is kept: this update comes only once. */
const RELAY_WAIT = `Never relay while a check of its agent's handoff is in flight (Reviewing or Verifying, or a done handoff its agent made while its turn still runs): a message cuts across that check: its review is missed, or its verifier is stopped until the agent's turn ends. Read the agent's issue with issue_read just before you relay: it says when a check is in flight, and gives every comment on it whole, by its id. To relay later, set a reminder with crew_remind naming the issue and the comment's id, and relay once issue_read shows no check in flight.`;

/** An issue's comments whole, in the order posted, each with its id, whose it is, when, and what it answers; as issue_read gives them. */
export function commentsText(comments: readonly Comment[]): string {
  if (comments.length === 0) return "None yet.";
  return comments.map(({ id, at, author, replyTo, text }) => `#### ${id}, ${whose(author)}, at ${new Date(at).toISOString()}${replyTo === null ? "" : `, answering ${replyTo}`}\n\n${text}`).join("\n\n");
}

/** What the regional manager can do about an issue left with no agent: start one, unless it closed since or its cap question locks it (lockOf). */
function restingNextStep(issueId: IssueId, lookups: Pick<Lookups, "capQuestions" | "view">): string {
  const closed = closedNow(issueId, lookups);
  if (closed !== null) return `${issueId} is ${STATUS_LABELS[closed]} now, so no agent can start on it.`;
  const lock = lockOf(issueId, lookups);
  if (lock === null) return "Start one with agent_start, or plan it again with issue_update.";
  return `Until the user answers ${lock.id}, the plugin's question at its cap, agent_start on ${issueId} is refused. ${capMovesText(issueId, lock.id, lookups.view(issueId))}`;
}

/** The issue's status when its view places it closed now, Done or Canceled; null when it is open, or bb's thread list couldn't give a view. */
function closedNow(issueId: IssueId, { view }: Pick<Lookups, "view">): IssueStatus | null {
  const status = view(issueId)?.status ?? null;
  return status !== null && isClosed(status) ? status : null;
}

/** What locks the issue now: its view's cap lock (IssueView capLock); when bb's thread list couldn't give a view, its unanswered cap question, as though it were open. */
function lockOf(issueId: IssueId, { capQuestions, view }: Pick<Lookups, "capQuestions" | "view">): CapQuestion | null {
  const read = view(issueId);
  return read === null ? unansweredCapQuestion(capQuestions(issueId)) : read.capLock;
}

/**
 * A decision the user answered: what was asked and offered, then the answer, marked as theirs. A
 * question the plugin asked at an issue's cap says so, and ends with what their choice leaves to do
 * (capNextStep).
 */
function answeredText(decision: Decision, when: string, lookups: Pick<Lookups, "record" | "view" | "agents">): string {
  const { id, question, options } = decision;
  const answer = answerOf(decision);
  // why throw: the event is recorded with the answer from the card, in one transaction (inbox-store.ts settleDecision).
  if (answer === null) throw new Error(`The decision ${id} is announced as answered, but has no answer.`);
  const offered = quotedLabels(options);
  const theirs = labelsOf(options).includes(answer.text) ? `They chose "${answer.text}".` : `Their answer, in their own words:\n\n${answer.text}`;
  if (!isCapQuestion(decision)) return `### The user answered your question ${id}\n\n${when} You asked: ${question} ${options.length === 0 ? "You offered no options." : `You offered: ${offered}.`} ${theirs}`;
  return `### The user answered ${id}, the plugin's question at ${decision.issueId}'s cap\n\n${when} It asked: ${question} It offered: ${offered}. ${theirs}\n\n${capNextStep(decision, lookups)}`;
}

/**
 * What the answer to a cap question leaves the manager to do about its issue (cap-choice.ts
 * choiceText), by where its view places it now, open or closed, its pull request as that view places
 * it, and its branch as its agents' handoffs recorded it (agent.ts issueBranch, with no thread read,
 * as catch-up reads none), which a cancel closes.
 */
export function capNextStep(decision: CapQuestion, { record, view, agents }: Pick<Lookups, "record" | "view" | "agents">): string {
  const { issueId } = decision;
  const closed = closedNow(issueId, { view });
  const branch = issueBranch(agents().filter((agent) => agent.issueId === issueId), () => null, record(issueId))?.branch ?? null;
  return choiceText(issueId, capChoice(decision), { pr: view(issueId)?.pr ?? null, branch, closedAs: closed === null ? null : STATUS_LABELS[closed] });
}

/** The decisions still waiting for the user (`open`, board-groups.ts waitingDecisions), as catch-up lists them. */
export function openDecisionsText(open: readonly Decision[]): string {
  if (open.length === 0) return "## Decisions\n\nNone waiting for the user. Ask one with crew_ask_user when only the user can decide.";
  const lines = open.map(({ id, issueId, question, options, askedAt }) => `- ${id} on ${issueId ?? "no issue"}, asked ${new Date(askedAt).toISOString()}: ${question}${options.length === 0 ? "" : ` Options: ${quotedLabels(options)}.`}${issueId === null ? UNFILED_ANSWER : ""}`);
  return ["## Decisions\n\nWaiting for the user under Needs you on the board: a question on an issue as that issue's line there, answered in its feed. Their answer there wakes you; don't ask again meanwhile. One they answer in your thread or a comment instead, record with crew_record_answer; withdraw one that's moot with crew_withdraw_question.", ...lines].join("\n\n");
}

/** How a question on no issue is answered, as catch-up lists it. why: no card holds it, so the user can only answer it in the manager's thread. */
const UNFILED_ANSWER = " It names no issue, so the user answers it in your thread, where its row under Needs you takes them: record their answer with crew_record_answer.";

/** The reminders section of a catch-up: every reminder the thread has set, soonest due first. */
export function remindersText(reminders: readonly Reminder[]): string {
  if (reminders.length === 0) return "## Reminders\n\nNone set. Set one with crew_remind instead of waiting or polling.";
  return ["## Reminders\n\nCancel one with crew_remind and its id as cancel.", ...reminders.map((reminder) => `- ${reminderText(reminder)}`)].join("\n\n");
}

/** One reminder in a line: its id, when it is next due, how often it repeats, and its note. */
export function reminderText({ id, note, dueAt, everyMs }: Reminder): string {
  return `${id}, due ${new Date(dueAt).toISOString()}${everyMs === null ? "" : `, then every ${intervalText(everyMs)}`}: ${note}`;
}

/**
 * What a pass filed, after its report: the follow-up its settling filed of the findings its
 * issue's rounds held without blocking it (rounds/follow-up.ts), named; nothing when it filed none.
 */
function passedLine({ issueId, followUpId }: Check, titles: Lookups["titles"]): string {
  if (followUpId === null) return "";
  return `\n\nIt passed, so the plugin filed every finding its rounds held without blocking it, its reviewers' and its verifiers' own, as ${titled(followUpId, titles)}, top-level in Backlog and depending on ${issueId}: agent_start on it is refused while ${issueId} is open. It has no done-criteria yet: plan it with issue_update before an agent starts on it, or cancel it if the user doesn't want it.`;
}

/**
 * What a merge leaves of the issue's review: how many findings its rounds held that no follow-up
 * collected (rounds/follow-up.ts unfiledAtMerge), as when it passed with only nits left, or merged
 * with a failed verdict. Nothing is filed now; nothing when there are none.
 */
function unfiledLine(record: readonly Handed[]): string {
  const unfiled = unfiledAtMerge(record.flatMap(({ check }) => (check === null ? [] : [check]))).length;
  if (unfiled === 0) return "";
  return ` It merged with ${unfiled === 1 ? "1 review finding" : `${unfiled} review findings`} its rounds held that no follow-up collected. Nothing is filed for ${unfiled === 1 ? "it" : "them"} now; ${unfiled === 1 ? "it stays" : "they stay"} in the issue's feed.`;
}

/** The handoff an event or a check names. why throw: each is inserted with its handoff, in one transaction. */
function handedOf(id: HandoffId, { handoff }: Lookups): Handed {
  const handed = handoff(id);
  if (handed === null) throw new Error(`The handoff ${id} is missing.`);
  return handed;
}

/** What became of the fix round of a failed verdict that is the coordinating thread's, when it was tried. */
function fixRoundNote(verdict: Verdict): string {
  if (mayHaveReachedAgent(verdict)) return MAY_HAVE_REACHED_AGENT;
  const refused = verdict.state === "returned" && verdict.settlement.kind === "checked" ? verdict.settlement.refused : null;
  return refused === null ? "" : `bb refused the verifier's findings when the plugin sent them to the agent as its automatic fix round, so the agent never got them and the round is not spent. bb answered: ${refused}. `;
}

const MAY_HAVE_REACHED_AGENT =
  "The plugin was cut off while it sent the verifier's findings to the agent as its automatic fix round (it stopped, or bb's answer never came back whole), and nothing bb keeps shows whether they arrived: they may or may not have. Read the issue with issue_read before you message the agent, so it doesn't get them twice. ";

const MOVE_TO_AN_AGENT =
  "bb's git plugin read changed files in your working tree when your turn ended, and the board warns the user of it. You never edit project files yourself, and you never touch your working tree: no stash, revert, checkout or deletion, not even of files you changed, since the user may have edited the same files. First propose, in a crew_ask_user decision, an issue whose agent redoes the change properly on its own branch, always, whatever the user's rules say: describe its title, brief and done-criteria, file it with issue_create, and start its agent only once they agree. In the same decision, ask the user whether to discard the changes in your environment: discarding them is theirs to do, never yours. If you made none of these changes, they are the user's: leave them and say so in your reply. The warning stays until a turn of yours ends with a clean tree.";

/**
 * What a failed done handoff leaves the regional manager to do, led by what its failure asked the
 * user at the issue's cap, if it did: nothing once the issue closed, as by a merge or a cancel;
 * else decide, or, while the issue's cap question is open, only what works then (rounds/cap.ts).
 */
function failedNextStep(check: Check, askedId: DecisionId | null, lookups: Pick<Lookups, "decision" | "capQuestions" | "view" | "record" | "prOf">): string {
  const asked = askedId === null ? null : askedQuestion(lookups.decision(askedId));
  const led = asked === null ? "" : `This was ${askedText(check.issueId, asked, mayHaveReachedAgent(check.verdict))}. `;
  const closed = closedNow(check.issueId, lookups);
  // why first: a closed issue takes no agent, and its question no longer waits for the user.
  if (closed !== null) return `${led}${closedText(check.issueId, closed, asked)}`;
  const open = lockOf(check.issueId, lookups);
  if (open === null) {
    const offer = acceptOffer(check, lookups);
    return `${led}${FAILED_IS_YOURS}${offer === null ? "" : ` ${offer.kind === "offer" ? acceptMove(check.issueId) : offer.why}`}`;
  }
  const held = asked?.id === open.id ? "" : `Nothing went back to an agent: the plugin's question at ${check.issueId}'s cap (${open.id}) is still open. `;
  return `${led}${held}Until the user answers ${open.id}, agent_start, agent_message and an accept of ${check.issueId} are refused. ${capMovesText(check.issueId, open.id, lookups.view(check.issueId))}`;
}

/**
 * Whether a failure's update offers the accept (issues.ts acceptEdit) as catch-up reads it now:
 * `offer` while it still goes through, the check still the issue's latest, the issue open and no
 * cap question locking it; `superseded`, with what superseded it, when it would have but no longer
 * does; null when it never would, as on a failure on more than review findings.
 */
function acceptOffer(check: Check, lookups: Pick<Lookups, "view" | "record" | "capQuestions" | "prOf">): { kind: "offer" } | { kind: "superseded"; why: string } | null {
  const { issueId } = check;
  if (!acceptableAsIs(check, lookups.prOf)) return null;
  const closed = closedNow(issueId, lookups);
  if (closed !== null) return { kind: "superseded", why: `It can't be accepted as it is now: ${issueId} is ${STATUS_LABELS[closed]}.` };
  if (!isLatest(check, lookups)) return { kind: "superseded", why: `It can't be accepted as it is now: a newer handoff of ${issueId} replaced it, so decide on that one's verdict, which crew_catch_up brings you.` };
  const lock = lockOf(issueId, lookups);
  if (lock !== null) return { kind: "superseded", why: `It can't be accepted as it is now: the plugin asked the user at ${issueId}'s cap (${lock.id}), and until they answer, accepting it is theirs to decide there.` };
  return { kind: "offer" };
}

/** Whether the check is still its issue's latest check of a done handoff, the one an accept judges (status.ts latestChecked). */
const isLatest = (check: Check, { record }: Pick<Lookups, "record">): boolean => latestChecked(record(check.issueId))?.check.id === check.id;

/** The accept a failure on review findings alone allows (issues.ts acceptEdit), as catch-up offers it. */
const acceptMove = (issueId: IssueId): string =>
  `It failed on review findings alone, so you may accept it as it is: issue_update { id: "${issueId}", status: "in-review", decision: "<why>" } puts it In review until its pull request merges, and files the findings it leaves, its unfixed must-fixes among them, as a follow-up.`;

/** What a failure on an issue closed since (`status`, Done or Canceled) leaves to do: nothing; its question, if it asked one (`asked`), no longer waits. */
const closedText = (issueId: IssueId, status: IssueStatus, asked: CapQuestion | null): string =>
  `${issueId} is ${STATUS_LABELS[status]} now, so no agent can start on it and this failure needs nothing from you${asked === null ? "" : `; ${asked.id} no longer waits for the user, as no round is left for an answer to allow`}.`;

const FAILED_IS_YOURS =
  "It failed verification and is yours to decide: message the agent with agent_message, stop it with agent_stop and start a fresh agent on the issue with agent_start, or ask the user.";

/** A handoff whole: its status, summary, and commit and pull request, every item of every list, then a done one's report or verdict. */
export function handoffText({ handoff, check }: Handed, lookups: Pick<Lookups, "agents">): string {
  const report = [handoffFieldsText(handoff)];
  const delivery = handoff.status === "done" ? handoff.delivery : null;
  if (delivery?.kind === "report") report.push(`#### Report\n\n${reportFileText(handoff.issueId, delivery.file)}\n\n${delivery.report}`);
  if (check !== null) report.push(`#### Verdict\n\n${verdictText(check, lookups)}`);
  return report.join("\n\n");
}

/** A final check whole, as crew_catch_up and issue_read print it: "Final check on main at 4be0a17: …", or where it stands. */
export function finalCheckText(check: FinalCheck, lookups: Pick<Lookups, "agents">): string {
  const { merged } = check.subject;
  return `Final check of ${merged.length === 0 ? "the default branch" : `the merged work of ${merged.join(", ")}`}: ${verdictText(check, lookups)}`;
}

/**
 * What the regional manager does about a final check made final, by where its parent stands now
 * (`view`, as the board in the same catch-up places it; null: bb's thread list couldn't be read).
 * why from the view, never from the check's outcome: a sub-issue filed under the parent, or the
 * manager's close, places it instead of a verdict that returned after it.
 */
function finalNextStep({ id, issueId, verdict }: FinalCheck, view: IssueView | null): string {
  if (view === null) return `Where ${issueId} stands now couldn't be read with the board: call crew_catch_up again before you act on it.`;
  const now = `${issueId} is ${STATUS_LABELS[view.status]}${view.needsYou === null ? "" : " and Needs you"}`;
  if (view.placing?.id !== id) return `${now}. This final check no longer places it: the board below says where it stands.`;
  const result = outcome(verdict);
  switch (result) {
    case "pass":
      return `${now}.`;
    case "fail":
    case "could-not-run":
      return `${now}. File the fix as a new sub-issue of ${issueId} (issue_create with parent "${issueId}") and start its agent: once it is Done and merged, a new final check starts by itself. A final check never goes back to anyone, and isn't run again without new merged work. Or ask the user.`;
    case "unverified":
      return `${now}: nobody checked it on the default branch. Read what its sub-issues did, then accept it with issue_update { id: "${issueId}", status: "done" }, or ask the user.`;
    case "pending":
    case "waiting-for-ci":
    case "superseded":
      // why: a checked event is recorded once the verdict is final, which none of these is.
      return "";
    default:
      return result satisfies never;
  }
}

/** A handoff's own fields: its status, summary, and commit and pull request, then every item of every list under its `####` heading, and its attachments by name when it has any. */
export function handoffFieldsText(handoff: Handoff): string {
  const head = [`Status: ${handoff.status}`, `Summary: ${handoff.summary}`];
  const delivery = handoff.status === "done" ? handoff.delivery : null;
  if (delivery?.kind === "commit") head.push(`Commit: ${delivery.headSha}`, `Pull request: ${delivery.prUrl ?? "none"}`);
  const lists = (
    [
      ["Did", handoff.did],
      ["Evidence", handoff.evidence],
      ["Concerns", handoff.concerns],
      ["Deviations", handoff.deviations],
      ["Findings", handoff.findings],
    ] as const
  ).map(([name, items]) => `#### ${name}\n\n${items.length === 0 ? "None." : items.map((item) => `- ${item.replaceAll("\n", "\n  ")}`).join("\n")}`);
  const attachments = attachmentsText(handoff.attachments, "Attachments");
  return [head.join("\n"), ...lists, ...(attachments === "" ? [] : [attachments])].join("\n\n");
}

/** Where a report was saved, and that handing it on is the regional manager's. */
function reportFileText(issueId: IssueId, file: MemoryFile): string {
  const home = reportFileOf(issueId);
  const kept = file === home ? "" : ` ${home} is not as the plugin last saved it there (someone edited or wrote it), so it is kept as it is.`;
  return `Saved in your memory as ${file}.${kept} The plugin gives it to no agent: name the file in the brief of an agent that needs it, which reads it with crew_memory_read.`;
}

/** A pull request or merge request as the plugin read it from its forge. Check names are the forge's, as the repository's CI names them. */
function prText(pr: PrSnapshot): string {
  const state = pr.state === "open" && pr.draft ? "open, as a draft" : pr.state;
  const review = { approved: "approved", "changes-requested": "changes requested", "unresolved-discussions": "unresolved discussions", none: "no approval or change request" }[pr.review];
  const ci = {
    none: "no checks reported",
    pending: "still running",
    pass: "passed",
    fail: `failed${pr.failedChecks.length === 0 ? "" : ` (${checkNamesText(pr.failedChecks)})`}`,
    blocked: "blocked on a manual job nobody has played",
  }[pr.ci];
  return `It is ${state} (${pr.url}), with ${review}; CI on its head ${pr.headSha.slice(0, 7)}: ${ci}.`;
}

/** What CI said about a verdict's commit, in a line (empty: the verdict is still to settle, and doesn't wait for CI). A verdict superseded while it waited never had CI judged. */
function ciLine(verdict: Extract<Verdict, { state: "returned" }>, ci: CiVerdict | null): string {
  if (ci === null) {
    if (verdict.settlement.kind === "waiting-for-ci") return "CI: still to finish on this commit; the verdict waits for it.";
    return verdict.settlement.kind === "superseded" ? "CI: not waited for; a newer handoff or a handover replaced it first." : "";
  }
  switch (ci.kind) {
    case "none":
      return "CI: no pull request to wait for.";
    case "no-checks":
      return `CI: no checks; ${FORGE[ci.forge].name} reported none on ${prRef(ci)} at this commit, after the wait for them.`;
    case "pass":
      return `CI: passed on ${prRef(ci)} at this commit.`;
    case "fail":
      return `CI: failed on ${prRef(ci)} at this commit${ci.failedChecks.length === 0 ? "" : `; failed checks, as ${FORGE[ci.forge].name} names them: ${checkNamesText(ci.failedChecks)}`}.`;
    case "not-checked":
      return `CI: not checked (${ci.reason}).`;
    default:
      return ci satisfies never;
  }
}

/** What the plugin's check found. A verifier's evidence is its own words, marked as such. */
function verdictText(check: Check, lookups: Pick<Lookups, "agents">): string {
  const { verdict, subject } = check;
  switch (verdict.state) {
    case "queued":
    case "running":
      return "Not in yet: a verifier is checking it.";
    case "returned": {
      const ci = ciVerdictOf(verdict);
      const failedBy = failureReasons(verdict);
      const label = failedBy.length > 0 ? "Failed verification" : ci === null ? "Passed every criterion" : "Verified";
      // why the checkout, must-fix findings, blocking defects and CI first when they failed the verdict: its criteria may all have passed.
      const reasons = failurePhrases(failedBy, subject.kind);
      const reason = reasons.length === 0 ? "" : ` ${reasons.join(", and ")}.`;
      const count = verdict.criteria.filter((check) => check.result === "pass").length;
      const by = verifiedOn(verdict, check, checkedAgents(check, lookups.agents()));
      const counted = `${label}:${reason} ${count} of ${verdict.criteria.length} criteria passed`;
      const head = [
        subject.kind === "handoff" ? `${counted}, checked at ${verdict.headSha} by a verifier on ${by}.` : `${counted} on ${subject.defaultBranch} at ${verdict.headSha}, by a verifier on ${by}.`,
        subject.kind === "handoff" ? checkoutText(verdict.headSha, verdict.checkout) : worktreeText(verdict.checkout),
        // why none for a final check: it judges the default branch, with no pull request to wait for.
        subject.kind === "handoff" ? ciLine(verdict, ci) : "",
        "Each result, with its evidence in the verifier's words:",
      ]
        .filter((part) => part !== "")
        .join(" ");
      const checks = verdict.criteria.map((check, i) => `${i + 1}. ${check.result.toUpperCase()}: ${check.criterion}\n   Shows: ${check.shows}\n   ${check.evidence.replaceAll("\n", "\n   ")}`);
      const blocking = verdict.blocking.length === 0 ? [] : [`Blocking defects it found, each failing the verdict:\n${verdict.blocking.map((defect) => `- ${defectText(defect, "  ")}`).join("\n")}`];
      const findings = verdict.findings.length === 0 ? "Findings: none." : `Findings:\n${verdict.findings.map((finding) => `- ${verifierFindingText(finding, "  ")}`).join("\n")}`;
      const attachments = attachmentsText(verdict.attachments, "The verifier's attachments");
      return [head, ...checks, ...blocking, findings, ...reviewText(check.review, verdict, check), ...(attachments === "" ? [] : [attachments])].join("\n\n");
    }
    case "could-not-run":
      return `Couldn't verify: ${verdict.reason}. Nobody has checked it against the done-criteria.`;
    case "superseded":
      return subject.kind === "handoff" ? "Replaced by a newer handoff before its verdict; that one is checked instead." : "Replaced by a newer final check before its verdict; that one is checked instead.";
    case "waived":
      return "Unverified: verification was off, so nobody has checked it against the done-criteria.";
    default:
      return verdict satisfies never;
  }
}

/** What a check filed its findings in: the follow-up that collected it, and when it was accepted as it is (null: never). */
type Filed = Pick<Check, "followUpId" | "acceptedAt">;

/**
 * Its review, as the regional manager reads it: that none was had and why, with the earlier
 * blocking findings the verifier triaged as unfixed then, or what the reviewer found, on what model, the verifier's totals of each triage, whether the findings that held went
 * to the agent, then each finding in the review's order with the verifier's word on it (review.ts
 * triageText) and its reason. Nothing for a check with no review stage.
 */
function reviewText(review: Review, verdict: Extract<Verdict, { state: "returned" }>, check: Pick<Check, "reviewer" | "issueId"> & Filed): string[] {
  const all = verdict.triage;
  const held = all.filter(holds).length;
  const each = all.map((finding) => `- ${findingText(finding, "  ")}\n  ${triageText(finding)}: ${finding.reason}`).join("\n");
  const triaged = (lead: string, note = ""): string[] => [[`${lead}; ${triageTotals(all)}.${note}`, ...(held === 0 ? [] : [heldSent(verdict, check)])].join(" "), each];
  if (review.state === "missed") {
    const missed = `Review: no review was had, as ${review.reason}`;
    return all.length === 0 ? [`${missed}.`] : triaged(`${missed}, so the verifier triaged the ${all.length} earlier blocking finding${all.length === 1 ? "" : "s"} as unfixed`);
  }
  if (review.state !== "reported") return [];
  const by = `${review.model.providerId} ${review.model.model}`;
  const named = namedReviewerNote(check);
  if (review.findings.length === 0) return [`Review: a reviewer on ${by} found nothing.${named}`];
  return triaged(`Review: a reviewer on ${by} reported ${all.length} finding${all.length === 1 ? "" : "s"}`, named);
}

/**
 * The verifier's totals, each triage with how many findings it got, in catch-up's order: "the
 * verifier anchored 1, downgraded 0, confirmed 2 and rejected 1". why a Record of every result: a
 * triage added later fails to compile here until catch-up words it.
 */
function triageTotals(findings: readonly Triaged[]): string {
  const words: Record<Triaged["result"], string> = { anchored: "anchored", downgraded: "downgraded", confirmed: "confirmed", rejected: "rejected" };
  const each = Object.entries(words).map(([result, word]) => `${word} ${findings.filter((finding) => finding.result === result).length}`);
  return `the verifier ${each.slice(0, -1).join(", ")} and ${each.at(-1)}`;
}

/**
 * Where the review findings that held went, as far as the plugin knows: those that fail the verdict
 * go back to the agent only with a failed verdict sent back as its fix round; the others never do
 * (review.ts FOLLOW_UP_RULE, othersWent).
 */
function heldSent(verdict: Extract<Verdict, { state: "returned" }>, { followUpId, acceptedAt }: Filed): string {
  const { failing, others } = heldFindings(verdict);
  const they = failing.length === 0 ? "They" : "The others";
  const failed = failing.length === 0 ? [] : [failingSent(verdict.settlement)];
  // why after where they went: an accepted verdict's failing findings went to the follow-up too, unfixed.
  const accepted = failing.length === 0 || acceptedAt === null || followUpId === null ? [] : [`You accepted it as it is, so they are filed in ${followUpId}, its follow-up, unfixed.`];
  const rest = others.length === 0 ? [] : [othersWent(they, verdict, followUpId)];
  return [...failed, ...accepted, ...rest].join(" ");
}

/**
 * Where the findings that held without failing a verdict went: into the follow-up that collected
 * them; to the issue's pass, still to come; or nowhere, when its pass filed none, because every one
 * was a nit (rounds/follow-up.ts onlyNits), or, for a pass settled before follow-ups, with no reason
 * the plugin can give.
 */
function othersWent(they: string, verdict: Extract<Verdict, { state: "returned" }>, followUpId: IssueId | null): string {
  if (followUpId !== null) return `${they} are filed in ${followUpId}, its follow-up.`;
  if (outcome(verdict) !== "pass") return `${they} don't go back to the agent: when the issue passes, they are filed as a follow-up, unless every one is a nit.`;
  // why only when they are: a pass settled before follow-ups existed filed none whatever was left.
  if (onlyNits(heldFindings(verdict).others)) return `${they} don't go back to the agent, and its pass filed no follow-up, as every finding left was a nit: they stay in the issue's feed.`;
  return `${they} didn't go back to the agent, and its pass filed no follow-up.`;
}

/** Whether the findings that fail a verdict reached the agent, as far as its settlement shows. */
function failingSent(settlement: Extract<Verdict, { state: "returned" }>["settlement"]): string {
  switch (settlement.kind) {
    case "sent-back":
      return "The ones that fail it went back to the agent with the failed verdict.";
    case "sending-back":
      return "The ones that fail it are on their way back to the agent with the failed verdict.";
    case "maybe-sent-back":
      return "The ones that fail it went with the failed verdict's findings, which may or may not have reached the agent.";
    case "pending":
    case "waiting-for-ci":
      return "None has gone to the agent yet.";
    case "checked":
    case "superseded":
      return "None of them went to the agent.";
    default:
      return settlement satisfies never;
  }
}

/**
 * What a verifier ran on, and why: on the verifier named on the issue, as named; else why not the
 * one named (an agent whose work it checks did that work on it, or bb can't run it where the check
 * runs); and whenever it is the model of one of those agents (`theirs`), that no other was
 * available, the one named included.
 */
function verifiedOn(verdict: Extract<Verdict, { state: "returned" }>, { verifier: named, issueId, subject }: Check, theirs: readonly Agent[]): string {
  const ran = `${verdict.model.providerId} ${verdict.model.model}`;
  const ownerOf = (model: Pick<Agent["execution"], "providerId" | "model">) => theirs.find(({ execution }) => sameModel(execution, model))?.id ?? null;
  const owner = verdict.sameModel ? ownerOf(verdict.model) : null;
  const own = owner === null ? "" : `, ${owner}'s own model, as no other was available`;
  if (named === null) return `${ran}${own}`;
  if (sameModel(named, verdict.model)) return own === "" ? `${ran}, as named on ${issueId}` : `${ran}${own}; it is also the one named on ${issueId}`;
  const namedOwner = ownerOf(named);
  const why = namedOwner !== null ? `${namedOwner} did the work on it` : `bb can't run it ${whereChecked(subject)}`;
  return `${ran}${own}, not the ${named.providerId} ${named.model} named on ${issueId}: ${why}`;
}

/** When the issue named a reviewer, that the one that ran is it: a named reviewer runs as named or not at all (review.ts reviewerExecution); "" when none was named. */
const namedReviewerNote = ({ reviewer: named, issueId }: Pick<Check, "reviewer" | "issueId">): string => (named === null ? "" : ` It ran as named on ${issueId}.`);

/** Where a check's verifier runs, as a place bb can or can't run a model: the agent's environment; for a final check, the regional manager's machine. */
function whereChecked(subject: Check["subject"]): string {
  switch (subject.kind) {
    case "handoff":
      return `in ${subject.agentId}'s environment`;
    case "final":
      return "on your machine";
    default:
      return subject satisfies never;
  }
}
