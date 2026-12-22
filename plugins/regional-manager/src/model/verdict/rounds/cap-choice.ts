import { answerOf, labelsOf, type Decision, type Option } from "../../decision.ts";
import type { IssueId } from "../../issue/issue.ts";
import { FORGE, prRef, type PrNumber } from "../pr.ts";

const CHOICES = ["accept", "round", "cancel"] as const;
type CapChoice = (typeof CHOICES)[number];

const OPTION: Record<CapChoice, string> = { accept: "Accept as is, file follow-ups", round: "One more round", cancel: "Cancel the issue" };

export const CAP_OPTIONS: Option[] = CHOICES.map((choice) => ({ label: OPTION[choice], details: null }));

const EARLIER_OPTION: Readonly<Record<string, CapChoice>> = { "Cancel it": "cancel", "Merge as is, file follow-ups": "accept" };

export function capChoice(question: Pick<Decision, "options" | "outcome">): CapChoice | null {
  const answer = answerOf(question);
  return answer === null ? null : choiceOf(question.options, answer.text);
}

export function choiceOf(options: readonly Option[], text: string): CapChoice | null {
  if (!labelsOf(options).includes(text)) return null;
  return EARLIER_OPTION[text] ?? CHOICES.find((choice) => OPTION[choice] === text) ?? null;
}

export function choicePhrase(choice: CapChoice): string {
  switch (choice) {
    case "accept":
      return "accept it as is into In review, with no further round, and file what it leaves open as a follow-up";
    case "round":
      return "one more round";
    case "cancel":
      return "stop its agent, close its pull request and cancel it";
    default:
      return choice satisfies never;
  }
}

type IssueNow = { pr: PrNumber | null; branch: string | null; closedAs: string | null };

export function choiceText(issueId: IssueId, choice: CapChoice | null, { pr, branch, closedAs }: IssueNow): string {
  if (closedAs !== null) return closedText(issueId, choice, closedAs, { pr, branch });
  switch (choice) {
    case "accept":
      return `They chose to accept ${issueId} as it is, with no further round: ${acceptMove(issueId)}`;
    case "round":
      return `They chose one more round for ${issueId}: tell its agent what to fix with agent_message, or hand ${issueId} to a fresh agent with agent_start. If that round fails verification too, the plugin asks them again.`;
    case "cancel":
      return `They chose to cancel ${issueId}: stop its agent with agent_stop, if one holds it; ${closeText(pr, branch)}; and cancel ${issueId} with issue_update (status "canceled").`;
    case null:
      return `They answered in their own words: read them for what they want. If they ask for In review, or for no more rounds, that is their accept: ${acceptMove(issueId)} Record their words as the decision. Any other answer allows one more round for ${issueId}.`;
    default:
      return choice satisfies never;
  }
}

function closedText(issueId: IssueId, choice: CapChoice | null, closedAs: string, { pr, branch }: Pick<IssueNow, "pr" | "branch">): string {
  const now = `${issueId} is ${closedAs} now`;
  if (choice !== "cancel") return `${now}, so their choice leaves nothing to do on it.`;
  return `${now}, so all their choice leaves is to ${closeText(pr, branch)}.`;
}

const acceptMove = (issueId: IssueId): string =>
  `run issue_update { id: "${issueId}", status: "in-review", decision: "<their answer, and why>" }, whatever its last verdict failed on. It puts ${issueId} In review until its pull request merges, and files what that verdict left open, whichever of its failed criteria, CI failure, must-fix findings and blocking defects it has, as one follow-up: file no other. Merging stays the user's call, so ask no agent to merge it.`;

function closeText(pr: PrNumber | null, branch: string | null): string {
  if (pr !== null) return `close its ${prText(pr)}, if it's still open, with \`${FORGE[pr.forge].close} ${pr.number}\``;
  const { github, gitlab } = FORGE;
  if (branch !== null) return `close its pull request or merge request, if one is open on its branch, with \`${github.close} ${branch}\` on GitHub or \`${gitlab.close} ${branch}\` on GitLab`;
  return `close its pull request or merge request, if it has one, with \`${github.close}\` on GitHub or \`${gitlab.close}\` on GitLab, and its number`;
}

const prText = (pr: PrNumber): string => `${FORGE[pr.forge].noun} ${prRef(pr)}`;
