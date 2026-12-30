import { z } from "zod";
import type { AgentId } from "./agent.ts";
import type { DiffStat } from "../changes/diff-stat.ts";
import { attachmentsSchema, givenAttachmentsSchema, storedAttachmentsSchema, type Copied, type Unattached } from "../attachment.ts";
import type { IssueId } from "../issue/issue.ts";
import { PIPELINES, type Kind } from "../issue/kind.ts";
import { memoryFileSchema } from "../memory-file.ts";
import type { CoordinatorId } from "../role.ts";
import type { Check, CheckId } from "../verdict/check.ts";
import { checkoutProblems, type CheckoutRead } from "../verdict/checkout.ts";

export const handoffIdSchema = z.uuid().brand<"handoffId">();
export type HandoffId = z.infer<typeof handoffIdSchema>;

export const commitSchema = z.string().regex(/^[0-9a-f]{40}$/);

export const handoffStatusSchema = z.enum(["done", "blocked", "gave-up"]);

const summarySchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\r\n]*$/, "A summary is one line");

const storedItemsSchema = z.array(z.string().trim().min(1).max(2_000)).max(50);

const stored = { did: storedItemsSchema, evidence: storedItemsSchema, concerns: storedItemsSchema, deviations: storedItemsSchema, findings: storedItemsSchema, attachments: storedAttachmentsSchema };

const givenItemsSchema = (max: number) => z.array(z.string().trim().min(1).max(max)).max(10);
const givenItems = givenItemsSchema(300);
const givenEvidence = givenItemsSchema(1_000);

const prUrlSchema = z.url({ protocol: /^https?$/ });

const reportSchema = z.string().trim().min(1).max(20_000);

export const handoffFieldsSchema = z.object({
  status: handoffStatusSchema.describe(
    "done: on a build issue, every done-criterion is met and committed; on a research issue, your report is written. blocked: you need a decision or hit a problem you didn't cause. gave-up: a retried approach failed again.",
  ),
  summary: summarySchema.describe("One line, up to 120 characters, your regional manager can pass on as it is. Don't open it with the status: it is shown after it, as in \"Blocked: <summary>\"."),
  did: givenItems.describe("What you did, one fact per item, up to 300 characters each and 10 items."),
  evidence: givenEvidence.describe("On a build issue, one item per done-criterion (with more than 10 criteria, group neighbouring ones in an item, as \"Criteria 10–11: …\"): the command you ran and the lines of its output that decide it, up to 1,000 characters each and 10 items. [] for none."),
  concerns: givenItems.describe("Risks your regional manager should act on, up to 300 characters each and 10 items. [] for none."),
  deviations: givenItems.describe("Where you departed from the brief, and why, up to 300 characters each and 10 items. [] for none."),
  findings: givenItems.describe("Things you noticed outside your brief, up to 300 characters each and 10 items. [] for none."),
  headSha: commitSchema.optional().describe("done on a build issue only, and required then: the 40-character output of `git rev-parse HEAD` after your last commit."),
  prUrl: prUrlSchema.optional().describe("done on a build issue only: the pull request (merge request on GitLab) you opened, if any."),
  report: reportSchema.optional().describe("done on a research issue only, and required then: your report, in markdown, up to 20,000 characters. It is your result: your regional manager reads it whole."),
  attachments: givenAttachmentsSchema,
});

const commitDeliverySchema = z.object({ kind: z.literal("commit"), headSha: commitSchema, prUrl: prUrlSchema.nullable() });
const givenReportSchema = z.object({ kind: z.literal("report"), report: reportSchema });
const reportDeliverySchema = givenReportSchema.extend({ file: memoryFileSchema });
const deliverySchema = z.discriminatedUnion("kind", [commitDeliverySchema, reportDeliverySchema]);

export const handoffBodySchema = z.object({
  ...stored,
  attachments: attachmentsSchema,
  report: reportDeliverySchema.omit({ kind: true }).nullable(),
});
export type HandoffBody = z.infer<typeof handoffBodySchema>;

export const handoffBody = (handoff: Handoff): HandoffBody => {
  const { did, evidence, concerns, deviations, findings, attachments } = handoff;
  return { did, evidence, concerns, deviations, findings, attachments, report: reportIn(handoff) };
};

function reportIn(handoff: HandoffReport): HandoffBody["report"] {
  if (handoff.status !== "done") return null;
  const { delivery } = handoff;
  switch (delivery.kind) {
    case "commit":
      return null;
    case "report":
      return { report: delivery.report, file: delivery.file };
    default:
      return delivery satisfies never;
  }
}

export const handoffReportSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), summary: summarySchema, ...stored, delivery: deliverySchema }),
  z.object({ status: z.enum(["blocked", "gave-up"]), summary: summarySchema, ...stored }),
]);
export type HandoffReport = z.infer<typeof handoffReportSchema>;

export type GivenReport = Copied<
  | Exclude<HandoffReport, { status: "done" }>
  | (Omit<Extract<HandoffReport, { status: "done" }>, "delivery"> & { delivery: z.infer<typeof commitDeliverySchema> | z.infer<typeof givenReportSchema> })
>;

type Made = { id: HandoffId; coordinatorId: CoordinatorId; issueId: IssueId; agentId: AgentId; at: number; turnSeq: number; changes: DiffStat | null };

type Standing = { standsThrough: number | null };

export type NewHandoff = Made & HandoffReport;

export type Handoff = NewHandoff & Standing;

export type Handed = { handoff: Handoff; check: Check | null };

export type GivenHandoff = Made & GivenReport;

export function reportOf({ status, headSha, prUrl, report, ...fields }: Omit<z.infer<typeof handoffFieldsSchema>, "attachments">, kind: Kind): Unattached<GivenReport> | { refused: string } {
  if (status !== "done") return { status, ...fields };
  const { delivers, label } = PIPELINES[kind];
  switch (delivers) {
    case "commit":
      if (headSha === undefined) return { refused: "A done handoff needs headSha: the output of `git rev-parse HEAD` after your last commit." };
      return { status, ...fields, delivery: { kind: "commit", headSha, prUrl: prUrl ?? null } };
    case "report":
      if (report === undefined) return { refused: `A done handoff of a ${label.toLowerCase()} issue needs report: your report, in markdown. It names no commit.` };
      return { status, ...fields, delivery: { kind: "report", report } };
    default:
      return delivers satisfies never;
  }
}

type JudgedReport = Extract<HandoffReport, { status: "done" }> & { delivery: { kind: "commit"; headSha: string } };

export const isJudged = (report: HandoffReport): report is JudgedReport => report.status === "done" && report.delivery.kind === "commit";

export type Currency = "current" | "unjudged" | "ended";

export function currencyOf(handoff: Handoff, latestTurnSeq: number | null): Currency {
  if (handoff.standsThrough === null) return "ended";
  if (latestTurnSeq === null || latestTurnSeq <= handoff.standsThrough) return "current";
  return isJudged(handoff) ? "unjudged" : "ended";
}

export type TurnLeft = { stands: true } | { voided: string };

export function turnEndOf({ handoff, check }: Handed, read: CheckoutRead): TurnLeft | { voided: string; unlessAccepted: CheckId; byCode: TurnLeft } {
  if (!isJudged(handoff)) throw new Error(`The handoff ${handoff.id} is not a done handoff of a commit, so no turn's end judges it.`);
  const byCode = codeLeft(handoff.delivery.headSha, read);
  if (check?.verdict.state === "returned" && check.verdict.settlement.kind === "sent-back" && check.acceptedAt === null) {
    return { voided: "its verifier's findings went back to it, and it ended a turn without handing off again", unlessAccepted: check.id, byCode };
  }
  return byCode;
}

function codeLeft(headSha: string, read: CheckoutRead): TurnLeft {
  if (read.kind === "unread") return { voided: `bb's git plugin couldn't read its environment as the turn ended (${read.reason}), so its code isn't known to be unchanged` };
  const problems = checkoutProblems(headSha, read.checkout);
  return problems.length === 0 ? { stands: true } : { voided: problems.join("; ") };
}

export function acceptedOf(record: readonly Handed[]): (Handed & { check: Check }) | null {
  const latest = latestChecked(record);
  return latest !== null && latest.check.acceptedAt !== null ? latest : null;
}

export const latestChecked = (record: readonly Handed[]): (Handed & { check: Check }) | null =>
  record.flatMap(({ handoff, check }) => (check === null ? [] : [{ handoff, check }])).at(-1) ?? null;
