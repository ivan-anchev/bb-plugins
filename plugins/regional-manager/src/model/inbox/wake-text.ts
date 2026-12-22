import type { AgentId } from "../agent/agent.ts";
import { compactAtText } from "../compaction/compact-at.ts";
import type { Decision, DecisionId } from "../decision.ts";
import type { IssueId } from "../issue/issue.ts";
import type { Check, CheckId } from "../verdict/check.ts";
import { capChoice, choicePhrase } from "../verdict/rounds/cap-choice.ts";
import { askedQuestion, askedText, isCapQuestion, type CapQuestion } from "../verdict/rounds/cap.ts";
import { PR_CHANGE_WORDS, prName } from "../verdict/pr.ts";
import { ciVerdictOf, failurePhrases, failureReasons, mayHaveReachedAgent, outcome } from "../verdict/verdict.ts";
import { DISPLAY_NAME } from "../../name.ts";
import type { InboxEvent, StoredEvent } from "./inbox-event.ts";
import { filesText } from "./own-tree.ts";

type Lookups = {
  titles: ReadonlyMap<IssueId, string>;
  check(id: CheckId): Check | null;
  decision(id: DecisionId): Decision | null;
};

export function doorbellText(events: readonly StoredEvent[], lookups: Lookups): string {
  const count = events.length === 1 ? "1 update" : `${events.length} updates`;
  const lines = events.map(({ event }) => `- ${line(event, lookups)}`);
  return [`[${DISPLAY_NAME}] ${count}. Call crew_catch_up to read ${events.length === 1 ? "it" : "them"} in full.`, ...lines].join("\n");
}

export const compactedDoorbellText = (doorbell: string): string => `[${DISPLAY_NAME}] Your context was compacted before this wake: catch up first.\n${doorbell}`;

function line(event: InboxEvent, lookups: Lookups): string {
  const { titles, check, decision } = lookups;
  if (event.kind === "memory-edited") return `The user edited ${event.file}`;
  if (event.kind === "verification-toggled") return `The user turned verification of done handoffs ${event.verify ? "on" : "off"}`;
  if (event.kind === "chat-switched") return event.on ? "The user gave you a chat: from now on you reach them only with crew_reply" : "The user closed your chat: from now on they read this thread again";
  if (event.kind === "compact-at-changed") return `The user set your context to be compacted at ${compactAtText(event.compactAt)}`;
  if (event.kind === "reminder") return `Your reminder ${event.reminderId}: ${event.note}`;
  if (event.kind === "decision-answered") return answeredLine(askedOf(decision(event.decisionId)));
  if (event.kind === "coordinator-edited-files") return `Your own environment has ${filesText(event.fileCount)} changed after your turn: hand the change to an agent`;
  if (event.kind === "coordinator-tree-clean") return "Your own environment is clean again";
  if (event.kind === "checked") return checkedLine(checkedOf(check(event.checkId)), event.asked === null ? null : askedQuestion(decision(event.asked)), titles);
  if (event.kind === "unblocked") return `${titled(event.issueId, titles)} is unblocked: ${event.by} ${event.closedAs}`;
  if (event.kind === "comment-to-you") return `The user commented on ${titled(event.issueId, titles)}: ${event.commentId}`;
  const on = issueName(event.issueId, titles, event.agentId);
  switch (event.kind) {
    case "handoff":
      return `${on} handed off: ${event.status}`;
    case "sent-back":
      return `${on} handed off: done, ${failedVerification(checkedOf(check(event.checkId)))}, findings sent back to it (fix round ${event.round})`;
    case "idle-without-handoff":
      return `${on} ended its turn without a handoff`;
    case "answered":
      return `${on} ${errandEnd(event.lastAnswer)}`;
    case "failed":
      return `${on} failed`;
    case "needs-input":
      return `${on} is waiting on the user in its thread`;
    case "pr":
      return `${on} ${prName(event.pr)}: ${event.changes.map((change) => PR_CHANGE_WORDS[change]).join(", ")}`;
    case "returned-to-todo":
      return `${on} returned to Todo: its agent was ${event.how}`;
    case "comment":
      return `${on} commented: ${event.commentId}`;
    default:
      return event satisfies never;
  }
}

function answeredLine(decision: Decision): string {
  if (decision.askedBy !== null) return `The user answered ${decision.askedBy}'s question ${decision.id} on ${decision.issueId}: ${decision.question}`;
  const asWords = `The user answered your question ${decision.id}: ${decision.question}`;
  if (!isCapQuestion(decision)) return asWords;
  const choice = capChoice(decision);
  return choice === null ? asWords : `The user answered ${decision.id}, the plugin's question at ${decision.issueId}'s cap: ${choicePhrase(choice)}`;
}

export const errandEnd = (lastAnswer: string | null): string => (lastAnswer === null ? "ended the turn your message started without an answer" : "answered your message");

export const issueName = (issueId: IssueId, titles: ReadonlyMap<IssueId, string>, agentId: AgentId): string => `${titled(issueId, titles)} (${agentId})`;

export function titled(issueId: IssueId, titles: ReadonlyMap<IssueId, string>): string {
  const title = titles.get(issueId);
  return title === undefined ? issueId : `${issueId} "${title}"`;
}

export function checkedOf(check: Check | null): Check {
  if (check === null) throw new Error("A checked check is missing.");
  return check;
}

export function askedOf(decision: Decision | null): Decision {
  if (decision === null) throw new Error("An answered decision is missing.");
  return decision;
}

function checkedLine(check: Check, asked: CapQuestion | null, titles: ReadonlyMap<IssueId, string>): string {
  const { subject, issueId } = check;
  switch (subject.kind) {
    case "handoff":
      return `${issueName(issueId, titles, subject.agentId)} handed off: done, ${checkedAs(check)}${asked === null ? "" : `; ${askedText(issueId, asked, mayHaveReachedAgent(check.verdict))}`}`;
    case "final":
      return `${titled(issueId, titles)} final check: ${finalCheckedAs(check)}`;
    default:
      return subject satisfies never;
  }
}

function finalCheckedAs({ verdict }: Check): string {
  const result = outcome(verdict);
  switch (result) {
    case "pass":
      return "passed";
    case "fail":
      return "failed";
    case "could-not-run":
      return "could not run";
    case "unverified":
      return "not run, verification is off";
    case "pending":
    case "waiting-for-ci":
    case "superseded":
      return "not checked yet";
    default:
      return result satisfies never;
  }
}

export function failedVerification({ verdict }: Pick<Check, "verdict">): string {
  const because = verdict.state === "returned" ? failurePhrases(failureReasons(verdict), "handoff") : [];
  return ["failed verification", ...because].join(", ");
}

function checkedAs({ verdict }: Check): string {
  const result = outcome(verdict);
  const ci = verdict.state === "returned" ? ciVerdictOf(verdict) : null;
  switch (result) {
    case "pass":
      if (ci?.kind === "not-checked") return "verified, CI not checked";
      return ci?.kind === "no-checks" ? "verified, no CI checks" : "verified";
    case "fail": {
      const failed = failedVerification({ verdict });
      return mayHaveReachedAgent(verdict) ? `${failed}, findings may or may not have reached it` : failed;
    }
    case "could-not-run":
      return "could not be verified";
    case "unverified":
      return "unverified";
    case "pending":
    case "waiting-for-ci":
    case "superseded":
      return "not checked yet";
    default:
      return result satisfies never;
  }
}
