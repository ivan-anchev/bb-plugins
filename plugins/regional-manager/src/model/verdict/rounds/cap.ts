import { answerOf, isOpen, type Decision, type DecisionId } from "../../decision.ts";
import type { IssueId } from "../../issue/issue.ts";
import type { IssueView } from "../../issue/status.ts";
import type { Check } from "../check.ts";
import { failureHeadline, outcome, type Verdict } from "../verdict.ts";
import { capChoice } from "./cap-choice.ts";

export const MAX_FAILED_VERDICTS = 3;

export type CapQuestion = Decision & { issueId: IssueId; cap: number };

export const isCapQuestion = (decision: Decision): decision is CapQuestion => decision.cap !== null && decision.issueId !== null;

export const capQuestionsOf = (decisions: readonly Decision[], issueId: IssueId): CapQuestion[] =>
  decisions.filter((decision): decision is CapQuestion => isCapQuestion(decision) && decision.issueId === issueId);

export const countedFailures = (record: readonly { check: Check | null }[]): Check[] =>
  record.flatMap(({ check }) => (check !== null && check.subject.kind === "handoff" && outcome(check.verdict) === "fail" ? [check] : []));

export function capAsks(failed: number, questions: readonly Pick<CapQuestion, "cap" | "outcome">[]): number | null {
  if (failed < MAX_FAILED_VERDICTS || questions.some(isOpen)) return null;
  return questions.every(({ cap }) => cap < failed) ? failed : null;
}

export function capAccepts(questions: readonly Pick<CapQuestion, "options" | "outcome">[]): boolean {
  const latest = questions.at(-1);
  if (latest === undefined || answerOf(latest) === null) return false;
  const choice = capChoice(latest);
  return choice === "accept" || choice === null;
}

export const unansweredCapQuestion = (questions: readonly CapQuestion[]): CapQuestion | null => questions.find(isOpen) ?? null;

export const capLock = (questions: readonly CapQuestion[], closed: boolean): CapQuestion | null => (closed ? null : unansweredCapQuestion(questions));

export const stillWaits = (decision: Pick<Decision, "outcome" | "cap">, issueClosed: boolean): boolean => isOpen(decision) && !(decision.cap !== null && issueClosed);

export function questionWaitedOn<Question extends Pick<Decision, "outcome" | "cap">>(questions: readonly Question[], issueClosed: boolean): Question | null {
  const waiting = questions.filter((question) => stillWaits(question, issueClosed));
  return waiting.find(({ cap }) => cap === null) ?? waiting[0] ?? null;
}

export const mayGoBack = (failed: number, questions: readonly CapQuestion[]): boolean => unansweredCapQuestion(questions) === null && capAsks(failed, questions) === null;

export function askedQuestion(decision: Decision | null): CapQuestion {
  if (decision === null || !isCapQuestion(decision)) throw new Error("A failure's cap question is missing.");
  return decision;
}

export const capText = (cap: number): string =>
  cap === MAX_FAILED_VERDICTS ? `At its cap of ${MAX_FAILED_VERDICTS} failed verifications` : `At ${cap} failed verifications, past its cap of ${MAX_FAILED_VERDICTS}`;

const pastCap = (cap: number): string => (cap === MAX_FAILED_VERDICTS ? "its cap" : `past its cap of ${MAX_FAILED_VERDICTS}`);

export function capMovesText(issueId: IssueId, questionId: DecisionId, view: Pick<IssueView, "holder" | "subIssues"> | null): string {
  const wait = `Wait for their answer, which crew_catch_up brings you; or reply on ${issueId} with issue_comment, pointing them at ${questionId} in ${issueId}'s feed`;
  const openSubIssues = view?.subIssues != null && view.subIssues.done < view.subIssues.total;
  if (openSubIssues) return `${wait}. ${issueId} can't be canceled while sub-issues of it are open.`;
  return `${wait}; or ${view?.holder === null ? "" : "stop its agent with agent_stop and "}cancel ${issueId} with issue_update.`;
}

export function askedText(issueId: IssueId, { cap, id }: CapQuestion, mayHaveReached: boolean): string {
  const held = mayHaveReached ? "its findings may have reached its agent, as the plugin stopped while sending them; nothing more goes back to one" : "nothing went back to an agent";
  return `${issueId}'s ${ordinal(cap)} failed verification, ${pastCap(cap)}: ${held}, and the plugin asked the user (${id})`;
}

export function capQuestionText(issueId: IssueId, last: Extract<Verdict, { state: "returned" }>, cap: number): string {
  const passed = last.criteria.filter(({ result }) => result === "pass").length;
  return `${failureHeadline(last)}, ${passed} of ${last.criteria.length} criteria passed. ${issueId} has failed verification ${cap} times, ${pastCap(cap)}, and nothing goes back to an agent until you answer: accept it as is into In review and file what it leaves open as a follow-up, give it one more round, or cancel it and close its pull request.`;
}

export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}
