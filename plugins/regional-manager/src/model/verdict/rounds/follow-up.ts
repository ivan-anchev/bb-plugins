// A follow-up: when an issue passes, every finding its rounds held without blocking it, the
// reviewers' that the verifiers held and the verifiers' own, is filed as one new build issue, top-level in Backlog, that depends on its origin, so its agent never starts
// from a default branch without the origin's code. When the regional manager accepts a failure as
// it is, what failed the accepted round is filed with them: its unfixed must-fixes, its blocking
// defects, its criteria that didn't pass and CI's failure on its commit. Nothing here
// is stored but which follow-up collected each check (checks.follow_up_id) and when one was
// accepted (checks.accepted_at): what a round left over is read from its verdict, and a
// follow-up's first origin by following that column back.
import { z } from "zod";
import { MAX_TITLE_CHARS, type Issue, type IssueId, type NewIssue } from "../../issue/issue.ts";
import { clipped } from "../../one-line.ts";
import type { Check } from "../check.ts";
import { checkNamesText, prRef, type CiVerdict } from "../pr.ts";
import { defectText, findingText, severityNow, triageText, type BlockingDefect, type Triaged } from "../review.ts";
import { checkedPr, ciFailedAt, ciVerdictOf, heldFindings, verifierFindingText, type PrOfBranch, type Verdict, type VerifierFinding } from "../verdict.ts";
import { findingKey } from "./delta.ts";

/** A round's leftovers, numbered as the issue's feed numbers its rounds: the review's (leftoversOf) and the verifier's own findings (ownFindingsOf). */
type Collected = { round: number; leftovers: readonly Triaged[]; own: readonly VerifierFinding[] };

/** How a follow-up came to be filed: its origin passed, or the regional manager accepted its failure as it is. */
export const filedWhenSchema = z.enum(["passed", "accepted"]);
export type FiledWhen = z.infer<typeof filedWhenSchema>;

/** The issue a follow-up was filed for, and how. */
export type FollowUpOrigin = { issueId: IssueId; when: FiledWhen };

/** How the follow-up `id` was filed, from its origin's checks (`checks`): accepted when one that collected it was accepted, else passed. */
export const filedWhen = (checks: readonly Pick<Check, "followUpId" | "acceptedAt">[], id: IssueId): FiledWhen =>
  checks.some(({ followUpId, acceptedAt }) => followUpId === id && acceptedAt !== null) ? "accepted" : "passed";

/**
 * What a check left for a follow-up: every finding the verifier didn't reject that doesn't fail its
 * verdict on its own, downgraded ones included; on an accepted check, the ones that fail it first,
 * as nothing fixed them. [] while its verdict hasn't returned.
 */
export function leftoversOf({ verdict, acceptedAt }: Pick<Check, "verdict" | "acceptedAt">): Triaged[] {
  if (verdict.state !== "returned") return [];
  const { failing, others } = heldFindings(verdict);
  return acceptedAt === null ? others : [...failing, ...others];
}

/** The findings a check's verifier made itself, outside the review: every one, as none fails its verdict. [] while its verdict hasn't returned. */
export const ownFindingsOf = ({ verdict }: Pick<Check, "verdict">): VerifierFinding[] => (verdict.state === "returned" ? verdict.findings : []);

/** Whether leftovers file nothing: none is a confirmed should-fix or a downgraded must-fix, so every one is a nit. The one rule a pass files by. */
export const onlyNits = (leftovers: readonly Triaged[]): boolean => !leftovers.some(warrantsFollowUp);

/** Whether a verifier's own findings file nothing: each is a nit, by the severity it gave it. */
const ownOnlyNits = (own: readonly VerifierFinding[]): boolean => own.every(({ severity }) => severity === "nit");

/** A done-criterion as its verifier judged it. */
type JudgedCriterion = Extract<Verdict, { state: "returned" }>["criteria"][number];

/** CI's failure on a commit, with each failed check by name. */
type CiFailure = Extract<CiVerdict, { kind: "fail" }>;

/**
 * What failed the round `round` that the regional manager accepted as it is, besides its review
 * findings, which nothing fixed: the defects its verifier found that block it, its criteria that
 * didn't pass, each with the verifier's reason, and CI's failure on its commit (null: none known).
 */
type Unmet = { round: number; blocking: readonly BlockingDefect[]; criteria: readonly JudgedCriterion[]; ci: CiFailure | null };

/**
 * What the accepted round `round`'s check failed on besides its review findings (Unmet). Its CI
 * failure is the one its verdict settled with, else the one its work's pull request shows on the
 * checked commit as last read (`prOf`, verdict.ts checkedPr). why both: a verdict that fails on a
 * criterion settles without waiting for CI, which may fail on that commit before the accept.
 */
export function unmetOf({ verdict, subject }: Pick<Check, "subject"> & { verdict: Extract<Verdict, { state: "returned" }> }, round: number, prOf: PrOfBranch): Unmet {
  return { round, blocking: verdict.blocking, criteria: verdict.criteria.filter(({ result }) => result !== "pass"), ci: ciFailureOf(verdict, subject, prOf) };
}

/** CI's failure on the checked commit: as the verdict settled with it, else as its pull request was last read; null when neither shows one. */
function ciFailureOf(verdict: Extract<Verdict, { state: "returned" }>, subject: Check["subject"], prOf: PrOfBranch): CiFailure | null {
  const settled = ciVerdictOf(verdict);
  if (settled?.kind === "fail") return settled;
  const pr = checkedPr(subject, prOf);
  return pr !== null && ciFailedAt(subject, pr) ? { kind: "fail", forge: pr.forge, number: pr.number, failedChecks: pr.failedChecks } : null;
}

/** How a follow-up is filed: as its origin passed, or as the manager accepted its failure as it is, leaving what failed that round open (`unmet`). */
export type Filing = { when: "passed" } | { when: "accepted"; unmet: Unmet };

/** Whether an accept leaves nothing open besides its findings; a pass never does. */
const nothingUnmet = (filing: Filing): boolean => filing.when === "passed" || (filing.unmet.blocking.length === 0 && filing.unmet.criteria.length === 0 && filing.unmet.ci === null);

/**
 * The follow-up to file for `origin`'s collected rounds, titled after `firstOrigin`, the issue its
 * chain of follow-ups began at (`origin` itself when it is no follow-up); null when the rounds left
 * only nits (onlyNits, and each verifier's own finding at the severity it gave), which stay in the
 * origin's feed, and an accept (`filing`) left nothing else open. why decided before each finding
 * is listed once: a later round may hold a finding an earlier one held as a should-fix at a lower
 * severity, and the earlier round still qualifies. Its brief lists what an accept left open first,
 * each blocking defect once, then each review finding once, by file, line and claim as written
 * (delta.ts findingKey), and each of the verifiers' own once, by title and detail, from the latest
 * round that held it. why no done-criteria: the manager plans it before an agent can start
 * (issue.ts briefToStart).
 */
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
    rest: "backlog",
    parentId: null,
    dependsOn: [origin],
  };
}

/** Each blocking defect once, by its title and claim, in the order the verifier gave them. */
const uniqueDefects = (blocking: readonly BlockingDefect[]): BlockingDefect[] => [...new Map(blocking.map((defect) => [`${defect.title}\n${defect.claim}`, defect])).values()];

/**
 * The findings a merge leaves that no follow-up collected, of the issue's handoff checks (`checks`,
 * oldest first): every uncollected round's leftovers, and, when nothing collected the latest
 * returned verdict, the findings that fail it, which nothing fixed before the merge. why only the
 * latest's: a later round reviews the earlier blocking findings again (delta.ts), so its own carry
 * the ones still unfixed. why from its triage, settled or not: a merge read while the verdict waits
 * to be settled must count them as its settling will.
 */
export function unfiledAtMerge(checks: readonly Pick<Check, "subject" | "verdict" | "followUpId" | "acceptedAt">[]): Triaged[] {
  const uncollected = checks.filter(({ subject, followUpId }) => subject.kind === "handoff" && followUpId === null);
  const latest = checks.filter(({ subject, verdict }) => subject.kind === "handoff" && verdict.state === "returned").at(-1);
  const blocking = latest?.followUpId === null && latest.verdict.state === "returned" ? heldFindings(latest.verdict).failing : [];
  return [...uncollected.flatMap(leftoversOf), ...blocking];
}

/** A leftover with the round that held it. */
type Leftover<Finding> = Finding & { round: number };

/** Every leftover of one kind (`of`) once, by its identity (`key`), from the latest round that held it, in the order first held. */
function latestOfEach<Finding extends object>(collected: readonly Collected[], of: (round: Collected) => readonly Finding[], key: (finding: Finding) => string): Leftover<Finding>[] {
  const byIdentity = new Map<string, Leftover<Finding>>();
  for (const held of collected) for (const finding of of(held)) byIdentity.set(key(finding), { ...finding, round: held.round });
  return [...byIdentity.values()];
}

/** What a follow-up holds, by kind, as its description counts it: "A failed criterion, a CI failure and 2 review findings". */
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

/** Whether a leftover is worth a follow-up of its own: the reviewer's must-fix the verifier downgraded, or one that held as a should-fix. A nit never is. The one rule the pass files by and the feed marks a finding by (round.ts). */
export const warrantsFollowUp = (finding: Triaged): boolean => finding.severity === "must-fix" || severityNow(finding.severity, finding) === "should-fix";

/** What a follow-up's findings were left by, as its description words it. */
const LEFT: Record<FiledWhen, (origin: IssueId) => string> = {
  passed: (origin) => `held without blocking ${origin} when it passed`,
  accepted: (origin) => `left open when ${origin} was accepted as it is`,
};

/** How a follow-up's brief opens, by how it was filed. */
const OPENING: Record<FiledWhen, (origin: IssueId) => string> = {
  passed: (origin) => `The reviews and verifiers of ${origin} held these findings without blocking it, and it passed.`,
  accepted: (origin) =>
    `${origin} was accepted as it is (its decisions say why), with what failed its last round left open: these are what it failed on, and the findings its reviews and verifiers held.`,
};

/** How the verifier's word on a finding reads, by how it was filed: an accepted round's must-fixes were anchored, failing it. */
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

/** What an accept left open besides the findings, under its heading, a line each: its failed criteria, CI's failure, and its blocking defects; nothing when it left none. */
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

/** A title on one line, cut with an ellipsis to the characters an issue's title holds (issue.ts MAX_TITLE_CHARS). */
const oneTitle = (title: string): string => clipped(title, MAX_TITLE_CHARS);
