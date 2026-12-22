import { z } from "zod";
import { modelRefSchema } from "../agent/execution.ts";
import { headline } from "../one-line.ts";
import type { Verdict } from "./verdict.ts";

export const severitySchema = z.enum(["must-fix", "should-fix", "nit"]);
export type Severity = z.infer<typeof severitySchema>;

const originSchema = z.enum(["new", "missed", "unfixed"]);
type Origin = z.infer<typeof originSchema>;

export const MAX_FINDING_TITLE = 80;

export const reviewFindingSchema = z.object({
  title: z.string().min(1),
  file: z.string().min(1),
  line: z.number().int().min(1).nullable(),
  severity: severitySchema,
  claim: z.string().min(1),
  origin: originSchema.default("new"),
});
export type ReviewFinding = z.infer<typeof reviewFindingSchema>;

const storedFindingSchema = reviewFindingSchema
  .extend({ title: reviewFindingSchema.shape.title.optional() })
  .transform(({ title, ...finding }): ReviewFinding => ({ ...finding, title: title ?? headline(finding.claim, MAX_FINDING_TITLE) }));

export const MAX_REPORTED = 50;

const earlierAnswerSchema = z.object({ fixed: z.boolean(), note: z.string() });

const reviewerThreadIdSchema = z.string().min(1);

export const reviewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none") }),
  z.object({ state: z.literal("queued") }),
  z.object({ state: z.literal("running"), reviewerThreadId: reviewerThreadIdSchema, scoped: z.boolean().default(false) }),
  z.object({ state: z.literal("reported"), at: z.number(), reviewerThreadId: reviewerThreadIdSchema, findings: z.array(storedFindingSchema), earlier: z.array(earlierAnswerSchema).default([]), model: modelRefSchema }),
  z.object({ state: z.literal("missed"), at: z.number(), reviewerThreadId: reviewerThreadIdSchema.nullable(), reason: z.string() }),
]);
export type Review = z.infer<typeof reviewSchema>;

export const anchorSchema = z.enum(["bug", "safety", "regression", "criterion", "brief", "decision"]);
type Anchor = z.infer<typeof anchorSchema>;

const BUG_ANCHORS: ReadonlySet<Anchor> = new Set(["bug", "safety", "regression"]);

const ANCHOR_WORDS: Record<Anchor, string> = {
  bug: "a bug hit in normal use",
  safety: "a safety bug: one hit in normal use that loses data or does something irreversible",
  regression: "a regression: existing behaviour that breaks in normal use",
  criterion: "it breaks a done-criterion",
  brief: "it breaks a requirement the issue's brief states explicitly",
  decision: "it breaks a recorded decision",
};

export const ANCHOR_RULE = `A must-fix blocks the work only when it meets one of four anchors: a bug a user or agent hits in normal use, with the steps that reach it; a broken done-criterion; a broken requirement the issue's brief states explicitly, not one inferred from its intent; or a broken recorded decision. A bug that loses data or does something irreversible is a safety bug, and existing behaviour that breaks in normal use a regression: both are bugs hit in normal use, with their steps. Never blocking, so should-fix at most: a REVIEW.md or schrute-code principle violation, a missing test, unclear text, and a bug that needs a contrived setup to reach, such as a read held mid-await, a plugin disposed mid-call, calls interleaved by hand, a ref with shell or Markdown metacharacters, a reply lost in transit, or a state reachable only across an upgrade. A CREW.md or REVIEW.md rule blocks only when the brief states it or a done-criterion names it. Work that follows a recorded decision is never a finding.`;

export const MISSED_RULE =
  "A finding marked missed sits on code an earlier round reviewed unchanged: it never fails the verdict, whatever it breaks, safety included, so it is never anchored. A missed must-fix that holds is downgraded, its origin the reason even when it meets an anchor; a missed should-fix or nit that holds is triaged as any other.";

export const RECHECK_RULE =
  "Recheck each by its anchor: for a bug, safety or regression anchor, rerun its steps here, fixed only when they no longer reach it; for a criterion, brief or decision anchor, which has no steps, recheck the requirement it names, fixed when the work now meets it or the current brief and decisions no longer require it.";

export const storedStepsSchema = z
  .union([z.array(z.string().min(1)), z.string().min(1).transform(legacySteps)])
  .nullable()
  .default(null);

function legacySteps(line: string): string[] {
  const text = line.trim();
  const first = /^1\.\s+/.exec(text);
  if (first === null) return [text];
  const steps: string[] = [];
  let rest = text.slice(first[0].length);
  for (let n = 2; ; n++) {
    const next = new RegExp(`\\s${n}\\.\\s+`).exec(rest);
    if (next === null) return [...steps, rest.trim()];
    steps.push(rest.slice(0, next.index).trim());
    rest = rest.slice(next.index + next[0].length);
  }
}

export const blockingDefectSchema = z
  .object({ title: z.string().min(1).optional(), claim: z.string().min(1), anchor: anchorSchema, steps: storedStepsSchema })
  .transform(({ title, ...defect }) => ({ title: title ?? headline(defect.claim, MAX_FINDING_TITLE), ...defect }));
export type BlockingDefect = z.output<typeof blockingDefectSchema>;

const stepsText = (steps: readonly string[]): string => steps.map((step, i) => `${i + 1}. ${step.replaceAll(/\s+/g, " ")}`).join(" ");

export function anchorProblem({ anchor, steps }: { anchor: Anchor; steps: readonly string[] | null }, otherwise: string): string | null {
  if (BUG_ANCHORS.has(anchor)) return steps === null ? `a ${anchor} anchor needs steps, the normal-use steps that reach it; a bug that needs a contrived setup to reach meets no anchor: ${otherwise}` : null;
  return steps === null ? null : `a ${anchor} anchor takes no steps, as it is no bug: pass steps as null`;
}

const anchorText = ({ anchor, steps }: { anchor: Anchor; steps: readonly string[] | null }): string =>
  `as ${ANCHOR_WORDS[anchor]}${steps === null ? "" : `, reached by: ${stepsText(steps)}`}`;

export const defectText = (defect: BlockingDefect, indent = ""): string => `${defect.title} (blocks, ${anchorText(defect)}): ${defect.claim.replaceAll("\n", `\n${indent}`)}`;

export const FOLLOW_UP_RULE =
  "Only an anchored must-fix goes back to the agent, in its automatic fix round. The other findings that hold don't: when the issue passes, the plugin files them all as one follow-up issue in Backlog, blocked until the issue is Done, unless every one is a nit, which stays in the issue's feed.";

export const triageVariants = <Common extends z.ZodRawShape, Steps extends z.ZodType<readonly string[] | null>>(common: Common, steps: Steps) =>
  z.discriminatedUnion("result", [
    z.object({ result: z.literal("rejected"), ...common }),
    z.object({ result: z.literal("confirmed"), ...common }),
    z.object({ result: z.literal("anchored"), anchor: anchorSchema, steps, ...common }),
    z.object({ result: z.literal("downgraded"), to: severitySchema, ...common }),
  ]);
export const triageSchema = triageVariants({ reason: z.string().min(1) }, storedStepsSchema);
type Triage = z.output<typeof triageSchema>;

export type Triaged = ReviewFinding & Triage;

export const TRIAGE_RULE = `Rejected: it doesn't hold, or isn't worth fixing. Confirmed: a should-fix or nit that holds. Anchored: a must-fix that holds and meets an anchor; name it as its anchor: bug, safety or regression for a bug hit in normal use, with steps, the normal-use steps that reach it; criterion, brief or decision for a broken done-criterion, explicit brief requirement or recorded decision. Downgraded: it holds at a lower severity than the reviewer's, named as to: a must-fix that meets no anchor is downgraded, never confirmed, to should-fix, or to nit only when it is a matter of taste. Give each its reason in a line. Only an anchored must-fix fails the verdict, as a failed criterion does, even when every criterion passes, and goes back to the agent: anchor one only when what you ran or read shows it holds and meets that anchor. The others that hold are filed as a follow-up when the issue passes, unless all are nits. ${MISSED_RULE}`;

export function triageProblem(finding: ReviewFinding, triage: Triage): string | null {
  const problem = severityProblem(finding, triage);
  if (problem !== null || triage.result !== "anchored") return problem;
  return anchorProblem(triage, "downgrade it to should-fix");
}

function severityProblem({ severity, origin }: ReviewFinding, triage: Triage): string | null {
  switch (triage.result) {
    case "rejected":
      return null;
    case "confirmed":
      return severity === "must-fix" ? `a must-fix that holds is ${origin === "missed" ? "downgraded" : "anchored, naming the anchor it meets, or downgraded"}, never just confirmed` : null;
    case "anchored":
      if (severity !== "must-fix") return `only a must-fix is anchored, and this one is a ${severity}: ${holdsAs(severity, origin)}`;
      return origin === "missed" ? `a missed finding is never anchored, safety included, as it sits on code an earlier round reviewed unchanged: ${holdsAs(severity, origin)}` : null;
    case "downgraded":
      return lowerThan(severity).includes(triage.to) ? null : `a downgrade goes lower than the reviewer's ${severity}, and ${triage.to} isn't: ${holdsAs(severity, origin)}`;
    default:
      return triage satisfies never;
  }
}

export function holds(triage: Triage): boolean {
  switch (triage.result) {
    case "rejected":
      return false;
    case "confirmed":
    case "anchored":
    case "downgraded":
      return true;
    default:
      return triage satisfies never;
  }
}

export function triageText(triage: Triage): string {
  return triage.result === "anchored" && triage.steps !== null ? `${triageWord(triage)}, reached by: ${stepsText(triage.steps)}` : triageWord(triage);
}

export function triageWord(triage: Triage): string {
  switch (triage.result) {
    case "rejected":
      return "Rejected";
    case "confirmed":
      return "Confirmed";
    case "anchored":
      return `Anchored, as ${ANCHOR_WORDS[triage.anchor]}`;
    case "downgraded":
      return `Downgraded to ${triage.to}`;
    default:
      return triage satisfies never;
  }
}

export const blocksWord = ({ anchor }: Pick<BlockingDefect, "anchor">): string => `Blocks, as ${ANCHOR_WORDS[anchor]}`;

export const severityNow = (severity: Severity, triage: Triage | null): Severity => (triage?.result === "downgraded" ? triage.to : severity);

const lowerThan = (severity: Severity): Severity[] => severitySchema.options.slice(severitySchema.options.indexOf(severity) + 1);

function holdsAs(severity: Severity, origin: Origin): string {
  const lower = `downgrade it to ${lowerThan(severity).join(" or ")}`;
  if (severity === "must-fix") return origin === "missed" ? lower : `anchor it, naming the anchor it meets, or ${lower}`;
  return lowerThan(severity).length === 0 ? "confirm it" : `confirm it, or ${lower}`;
}

export const firstReview = (verdict: Verdict): Review => (verdict.state === "queued" ? { state: "queued" } : { state: "none" });

export const isReviewing = (review: Review): boolean => review.state === "queued" || review.state === "running";

export const reviewPending = ({ review, verdict }: { review: Review; verdict: Pick<Verdict, "state"> }): boolean => verdict.state === "queued" && isReviewing(review);

export function triaged(findings: readonly ReviewFinding[], triage: readonly Triage[]): Triaged[] {
  if (findings.length !== triage.length) throw new Error(`The verdict triages ${triage.length} of the check's ${findings.length} findings.`);
  return findings.map((finding, i) => {
    const one = at(triage, i);
    const problem = isLegacyConfirmed(finding, one) ? null : isStepless(one) ? severityProblem(finding, one) : triageProblem(finding, one);
    if (problem !== null) throw new Error(`The verdict's triage of finding ${i + 1} breaks the triage rule: ${problem}.`);
    return { ...finding, ...one };
  });
}

const isLegacyConfirmed = ({ severity }: ReviewFinding, { result }: Triage): boolean => severity === "must-fix" && result === "confirmed";

const isStepless = (triage: Triage): boolean => triage.result === "anchored" && triage.steps === null && (triage.anchor === "safety" || triage.anchor === "regression");

export const findingText = (finding: ReviewFinding, indent = ""): string =>
  `${finding.title}\n${indent}${placeText(finding)} (${finding.severity}${finding.origin === "new" ? "" : `, ${finding.origin}`}): ${finding.claim.replaceAll("\n", `\n${indent}`)}`;

export const numberedText = (findings: readonly ReviewFinding[]): string => findings.map((finding, i) => `${i + 1}. ${findingText(finding, "   ")}`).join("\n");

export const placeText = ({ file, line }: Pick<ReviewFinding, "file" | "line">): string => `\`${file}${line === null ? "" : `:${line}`}\``;

function at(triage: readonly Triage[], i: number): Triage {
  const one = triage[i];
  if (one === undefined) throw new Error(`No triage for finding ${i + 1}.`);
  return one;
}
