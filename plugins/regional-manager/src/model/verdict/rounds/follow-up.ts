import { z } from "zod";
import { MAX_TITLE_CHARS, type Issue, type IssueId, type NewIssue } from "../../issue/issue.ts";
import { clipped } from "../../one-line.ts";
import type { Check } from "../check.ts";
import { checkNamesText, ciFailureIn, prRef, type CiFailure } from "../pr.ts";
import { defectText, findingText, severityNow, triageText, type BlockingDefect, type Triaged } from "../review.ts";
import { checkedPr, ciFailedAt, ciVerdictOf, heldFindings, verifierFindingText, type PrOfBranch, type ShownVerdict, type Verdict, type VerifierFinding } from "../verdict.ts";
import { findingKey } from "./delta.ts";

type Collected = { round: number; leftovers: readonly Triaged[]; own: readonly VerifierFinding[] };

export const filedWhenSchema = z.enum(["passed", "accepted"]);
export type FiledWhen = z.infer<typeof filedWhenSchema>;

export type FollowUpOrigin = { issueId: IssueId; when: FiledWhen };

export const filedWhen = (checks: readonly Pick<Check, "followUpId" | "acceptedAt">[], id: IssueId): FiledWhen =>
  checks.some(({ followUpId, acceptedAt }) => followUpId === id && acceptedAt !== null) ? "accepted" : "passed";

export function leftoversOf({ verdict, acceptedAt }: Pick<Check, "verdict" | "acceptedAt">): Triaged[] {
  if (verdict.state !== "returned") return [];
  const { failing, others } = heldFindings(verdict);
  return acceptedAt === null ? others : [...failing, ...others];
}

export const ownFindingsOf = ({ verdict }: { verdict: Verdict | ShownVerdict | null }): VerifierFinding[] => (verdict?.state === "returned" ? verdict.findings : []);

export const onlyNits = (leftovers: readonly Triaged[]): boolean => !leftovers.some(warrantsFollowUp);

const ownOnlyNits = (own: readonly VerifierFinding[]): boolean => own.every(({ severity }) => severity === "nit");

type JudgedCriterion = Extract<Verdict, { state: "returned" }>["criteria"][number];

type Unmet = { round: number; blocking: readonly BlockingDefect[]; criteria: readonly JudgedCriterion[]; ci: CiFailure | null };

export function unmetOf({ verdict, subject }: Pick<Check, "subject"> & { verdict: Extract<Verdict, { state: "returned" }> }, round: number, prOf: PrOfBranch): Unmet {
  return { round, blocking: verdict.blocking, criteria: verdict.criteria.filter(({ result }) => result !== "pass"), ci: ciFailureOf(verdict, subject, prOf) };
}

function ciFailureOf(verdict: Extract<Verdict, { state: "returned" }>, subject: Check["subject"], prOf: PrOfBranch): CiFailure | null {
  const settled = ciVerdictOf(verdict);
  if (settled?.kind === "fail") return settled;
  const pr = checkedPr(subject, prOf);
  return pr !== null && ciFailedAt(subject, pr) ? ciFailureIn(pr) : null;
}

export type Filing = { when: "passed" } | { when: "accepted"; unmet: Unmet };

const nothingUnmet = (filing: Filing): boolean => filing.when === "passed" || (filing.unmet.blocking.length === 0 && filing.unmet.criteria.length === 0 && filing.unmet.ci === null);

export function followUpPlan(origin: IssueId, firstOrigin: Pick<Issue, "id" | "title">, collected: readonly Collected[], filing: Filing): NewIssue | null {
  if (onlyNits(collected.flatMap(({ leftovers }) => leftovers)) && ownOnlyNits(collected.flatMap(({ own }) => own)) && nothingUnmet(filing)) return null;
  const findings = latestOfEach(collected, ({ leftovers }) => leftovers, findingKey);
  const own = latestOfEach(collected, ({ own }) => own, ({ title, detail }) => `${title}\n${detail}`);
  const open = filing.when === "accepted" ? { ...filing.unmet, blocking: uniqueDefects(filing.unmet.blocking) } : null;
  return {
    kind: "build",
    title: oneTitle(`Follow-ups from ${firstOrigin.id}: ${firstOrigin.title}`),
    description: `${countText(open, findings.length, own.length)} ${LEFT[filing.when](origin)}. Its brief lists each, with its round and the verifier's reason: check each still holds first. Plan this issue's done-criteria before an agent starts.`,
    brief: briefOf(origin, open, findings, own, filing.when),
    doneCriteria: [],
    verifier: null,
    reviewer: null,
    jira: null,
    rest: "backlog",
    parentId: null,
    dependsOn: [origin],
  };
}

const uniqueDefects = (blocking: readonly BlockingDefect[]): BlockingDefect[] => [...new Map(blocking.map((defect) => [`${defect.title}\n${defect.claim}`, defect])).values()];

export function unfiledAtMerge(checks: readonly Pick<Check, "subject" | "verdict" | "followUpId" | "acceptedAt">[]): Triaged[] {
  const uncollected = checks.filter(({ subject, followUpId }) => subject.kind === "handoff" && followUpId === null);
  const latest = checks.filter(({ subject, verdict }) => subject.kind === "handoff" && verdict.state === "returned").at(-1);
  const blocking = latest?.followUpId === null && latest.verdict.state === "returned" ? heldFindings(latest.verdict).failing : [];
  return [...uncollected.flatMap(leftoversOf), ...blocking];
}

type Leftover<Finding> = Finding & { round: number };

function latestOfEach<Finding extends object>(collected: readonly Collected[], of: (round: Collected) => readonly Finding[], key: (finding: Finding) => string): Leftover<Finding>[] {
  const byIdentity = new Map<string, Leftover<Finding>>();
  for (const held of collected) for (const finding of of(held)) byIdentity.set(key(finding), { ...finding, round: held.round });
  return [...byIdentity.values()];
}

function countText(unmet: Unmet | null, review: number, own: number): string {
  const counted = (count: number, one: string, many: string): string[] => (count === 0 ? [] : [count === 1 ? one : `${count} ${many}`]);
  const parts = [
    ...counted(unmet === null ? 0 : unmet.criteria.length, "a failed criterion", "failed criteria"),
    ...counted(unmet === null || unmet.ci === null ? 0 : 1, "a CI failure", "CI failures"),
    ...counted(unmet === null ? 0 : unmet.blocking.length, "a blocking defect", "blocking defects"),
    ...counted(review, "a review finding", "review findings"),
    ...counted(own, "a verifier's finding", "verifiers' findings"),
  ];
  const words = parts.length === 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export const warrantsFollowUp = (finding: Triaged): boolean => finding.severity === "must-fix" || severityNow(finding.severity, finding) === "should-fix";

const LEFT: Record<FiledWhen, (origin: IssueId) => string> = {
  passed: (origin) => `held without blocking ${origin} when it passed`,
  accepted: (origin) => `left open when ${origin} was accepted as it is`,
};

const OPENING: Record<FiledWhen, (origin: IssueId) => string> = {
  passed: (origin) => `The reviews and verifiers of ${origin} held these findings without blocking it, and it passed.`,
  accepted: (origin) =>
    `${origin} was accepted as it is (its decisions say why), with what failed its last round left open: these are what it failed on, and the findings its reviews and verifiers held.`,
};

const WORDS: Record<FiledWhen, string> = {
  passed: "confirmed at the reviewer's severity, or downgraded to the severity it names",
  accepted: "anchored to what it breaks, which failed the round; confirmed at the reviewer's severity; or downgraded to the severity it names",
};

function briefOf(origin: IssueId, unmet: Unmet | null, findings: readonly Leftover<Triaged>[], own: readonly Leftover<VerifierFinding>[], when: FiledWhen): string {
  const review = findings.map((finding) => `- Round ${finding.round}: ${findingText(finding, "  ")}\n  The verifier: ${triageText(finding)}. ${finding.reason.replaceAll("\n", "\n  ")}`);
  const theirs = own.map((finding) => `- Round ${finding.round}: ${verifierFindingText(finding, "  ")}`);
  return [
    `${OPENING[when](origin)} Each held when its round was verified, but a later round, or work merged since, may have fixed it: check that each still holds on the default branch before you change anything, and leave alone, saying so in your handoff, any that no longer does.`,
    ...(unmet === null ? [] : unmetSection(unmet)),
    ...(review.length === 0 ? [] : [`Each review finding with the round that held it last, its place, the reviewer's severity and claim, then the verifier's word on it (${WORDS[when]}) and its reason:`, review.join("\n")]),
    ...(theirs.length === 0 ? [] : ["Each finding a verifier made itself, outside the review, with the round that found it last, its title, the severity the verifier gave it and its detail:", theirs.join("\n")]),
  ].join("\n\n");
}

function unmetSection({ round, criteria, ci, blocking }: Unmet): string[] {
  const indented = (text: string): string => text.replaceAll("\n", "\n  ");
  const lines = [
    ...criteria.map(({ criterion, result, shows, evidence }) => `- Criterion: ${indented(criterion)} (${result === "fail" ? "failed" : "unverifiable"})\n  The verifier: ${indented(shows)}\n  ${indented(evidence)}`),
    ...(ci === null ? [] : [`- CI failed on ${prRef(ci)}${ci.failedChecks.length === 0 ? "." : `: ${checkNamesText(ci.failedChecks)}.`}`]),
    ...blocking.map((defect) => `- ${defectText(defect, "  ")}`),
  ];
  if (lines.length === 0) return [];
  return [`What failed round ${round}, the round it was accepted at, besides its review findings: each criterion that didn't pass with the verifier's reason, CI's failure with its failed checks, and each defect the verifier found that blocks it:`, lines.join("\n")];
}

const oneTitle = (title: string): string => clipped(title, MAX_TITLE_CHARS);
