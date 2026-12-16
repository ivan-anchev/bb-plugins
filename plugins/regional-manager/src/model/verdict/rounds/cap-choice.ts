// What the user chose at an issue's cap of failed verifications, and what each choice leaves the
// regional manager to do. The plugin offers three: accept the work as it is into In review and
// file what it leaves open as one follow-up, give it one more round, or cancel the issue. An
// answer in the user's own words makes none of them: the regional manager reads its words, which
// accept the work when they ask for In review or for no more rounds, and otherwise allow one more
// round. Only the plugin's own words are here, so a doorbell may hold them.
import { answerOf, labelsOf, type Decision, type Option } from "../../decision.ts";
import type { IssueId } from "../../issue/issue.ts";
import { FORGE, prRef, type PrNumber } from "../pr.ts";

const CHOICES = ["accept", "round", "cancel"] as const;
type CapChoice = (typeof CHOICES)[number];

/** Each choice's option, a numbered row in its question's card; each says what it does. */
const OPTION: Record<CapChoice, string> = { accept: "Accept as is, file follow-ups", round: "One more round", cancel: "Cancel the issue" };

/** The options a cap question offers, in the order the board shows them; each label says all it does. */
export const CAP_OPTIONS: Option[] = CHOICES.map((choice) => ({ label: OPTION[choice], details: null }));

/**
 * The options earlier questions offered, by the choice each still makes. why kept: those questions
 * keep their stored options, and their answers still read so.
 */
const EARLIER_OPTION: Readonly<Record<string, CapChoice>> = { "Cancel it": "cancel", "Merge as is, file follow-ups": "accept" };

/**
 * The choice the answer to a cap question makes (choiceOf); null while it is unanswered, or for an
 * answer in the user's own words.
 */
export function capChoice(question: Pick<Decision, "options" | "outcome">): CapChoice | null {
  const answer = answerOf(question);
  return answer === null ? null : choiceOf(question.options, answer.text);
}

/**
 * The choice an answer's text makes at a cap question offering `options`: the option it names, when
 * the question offered that option; null for an answer in the user's own words, which is any answer
 * naming no option the question offered.
 */
export function choiceOf(options: readonly Option[], text: string): CapChoice | null {
  if (!labelsOf(options).includes(text)) return null;
  return EARLIER_OPTION[text] ?? CHOICES.find((choice) => OPTION[choice] === text) ?? null;
}

/** The choice in a phrase, as a doorbell gives it after the question's id: "accept it as is into In review, with no further round, and file what it leaves open as a follow-up". */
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

/** Where the answered question's issue stands, as catch-up reads it: its pull request's number as its view places it (null: none known), its branch as its agents' handoffs recorded it (null: none recorded), and, once it is closed, its status's label (null: open). */
type IssueNow = { pr: PrNumber | null; branch: string | null; closedAs: string | null };

/**
 * What the answer `choice` (null: one in the user's own words) leaves the regional manager to do
 * about `issueId`, as catch-up gives it under the answer; a cancel closes its pull request. Once
 * the issue is closed (closedText), only that close can be left.
 */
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

/**
 * What the answer leaves once its issue is closed, as when its pull request merged, or the manager
 * canceled it, before this catch-up: every issue_update and agent step is refused on a closed issue,
 * so only a cancel's close of its pull request is left. why kept whatever its pull request's state:
 * the plugin stops reading a closed pull request, so a saved Closed may have been reopened since.
 */
function closedText(issueId: IssueId, choice: CapChoice | null, closedAs: string, { pr, branch }: Pick<IssueNow, "pr" | "branch">): string {
  const now = `${issueId} is ${closedAs} now`;
  if (choice !== "cancel") return `${now}, so their choice leaves nothing to do on it.`;
  return `${now}, so all their choice leaves is to ${closeText(pr, branch)}.`;
}

/**
 * The accept the user's answer asks of the manager (issues.ts acceptEdit), whatever the issue's last
 * verdict failed on. why no merge: merging stays the user's call.
 */
const acceptMove = (issueId: IssueId): string =>
  `run issue_update { id: "${issueId}", status: "in-review", decision: "<their answer, and why>" }, whatever its last verdict failed on. It puts ${issueId} In review until its pull request merges, and files what that verdict left open, whichever of its failed criteria, CI failure, must-fix findings and blocking defects it has, as one follow-up: file no other. Merging stays the user's call, so ask no agent to merge it.`;

/**
 * How to close the issue's pull request or merge request: by its number, with its forge's command,
 * if it's still open, as its state may have changed since the plugin last read it;
 * else by its branch, which each forge's CLI resolves to its change request, naming both forges'
 * commands, as no read says which forge it is on.
 */
function closeText(pr: PrNumber | null, branch: string | null): string {
  if (pr !== null) return `close its ${prText(pr)}, if it's still open, with \`${FORGE[pr.forge].close} ${pr.number}\``;
  const { github, gitlab } = FORGE;
  if (branch !== null) return `close its pull request or merge request, if one is open on its branch, with \`${github.close} ${branch}\` on GitHub or \`${gitlab.close} ${branch}\` on GitLab`;
  return `close its pull request or merge request, if it has one, with \`${github.close}\` on GitHub or \`${gitlab.close}\` on GitLab, and its number`;
}

/** A known change request in words: "pull request #41", "merge request !41". */
const prText = (pr: PrNumber): string => `${FORGE[pr.forge].noun} ${prRef(pr)}`;
