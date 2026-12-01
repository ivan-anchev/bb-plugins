// An agent's handoff: the one structured report it ends its work with, stored whole. A done handoff
// of a commit stands while its agent's later turns leave that commit checked out on a clean tree, as
// each turn's end is judged (server/agents/events/turn-end.ts); any other handoff stands until its
// thread starts another turn. The plugin compares turns, never clock times, because bb threads carry
// no last-activity time.
import { z } from "zod";
import type { AgentId } from "./agent.ts";
import { attachmentsSchema, givenAttachmentsSchema, storedAttachmentsSchema, type Copied, type Unattached } from "../attachment.ts";
import type { IssueId } from "../issue/issue.ts";
import { PIPELINES, type Kind } from "../issue/kind.ts";
import { memoryFileSchema } from "../memory-file.ts";
import type { CoordinatorId } from "../role.ts";
import type { Check, CheckId } from "../verdict/check.ts";
import { checkoutProblems, type CheckoutRead } from "../verdict/checkout.ts";

export const handoffIdSchema = z.uuid().brand<"handoffId">();
export type HandoffId = z.infer<typeof handoffIdSchema>;

/** A full commit id, as `git rev-parse HEAD` prints it. */
export const commitSchema = z.string().regex(/^[0-9a-f]{40}$/);

/** How an agent's work ended. */
export const handoffStatusSchema = z.enum(["done", "blocked", "gave-up"]);

const summarySchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\r\n]*$/, "A summary is one line");

/**
 * A list as stored: the bounds agent_handoff once took, kept so a handoff stored under them still
 * parses and shows. why wider than what agent_handoff takes now: its caps apply to what an agent
 * writes next, never to what it wrote then.
 */
const storedItemsSchema = z.array(z.string().trim().min(1).max(2_000)).max(50);

/**
 * What every handoff stores beside its summary: its lists and its attachments. why attachments on
 * every status: a blocked handoff can show the error it hit, at no extra cost.
 */
const stored = { did: storedItemsSchema, evidence: storedItemsSchema, concerns: storedItemsSchema, deviations: storedItemsSchema, findings: storedItemsSchema, attachments: storedAttachmentsSchema };

/**
 * A list as agent_handoff takes it: at most 10 items of at most `max` characters each. why short:
 * the issue's feed shows each item as one line, so each is one fact (How you write, roles.ts).
 */
const givenItemsSchema = (max: number) => z.array(z.string().trim().min(1).max(max)).max(10);
const givenItems = givenItemsSchema(300);
/** why longer: an evidence item quotes the command and the lines of its output that decide its criterion. */
const givenEvidence = givenItemsSchema(1_000);

const prUrlSchema = z.url({ protocol: /^https?$/ });

/** A research issue's result: the agent's report, in markdown, whole. */
const reportSchema = z.string().trim().min(1).max(20_000);

/**
 * What agent_handoff takes: one flat object, then checked as a report of its issue's kind
 * (reportOf). why flat: a model's tool schema must be an object at its top.
 */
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

/**
 * What an agent's done handoff hands over, by what its issue's kind delivers (kind.ts). why a
 * union keyed by what is delivered: a kind that delivers something else is a new variant, and a
 * check's subject (check.ts) takes a commit by type.
 */
const commitDeliverySchema = z.object({ kind: z.literal("commit"), headSha: commitSchema, prUrl: prUrlSchema.nullable() });
const givenReportSchema = z.object({ kind: z.literal("report"), report: reportSchema });
/** `file`: where the plugin saved the report in its regional manager's memory as it stored the handoff (report-file.ts). */
const reportDeliverySchema = givenReportSchema.extend({ file: memoryFileSchema });
const deliverySchema = z.discriminatedUnion("kind", [commitDeliverySchema, reportDeliverySchema]);

/**
 * What an open round shows of its handoff: the agent's account of it, its attachments, and the
 * report it delivered with its file (null: none, as a build or a blocked handoff delivers none). why
 * not its id, time, status or summary: the folded round carries those; nor a commit: the verdict
 * names the one checked.
 */
export const handoffBodySchema = z.object({
  ...stored,
  attachments: attachmentsSchema,
  report: reportDeliverySchema.omit({ kind: true }).nullable(),
});
export type HandoffBody = z.infer<typeof handoffBodySchema>;

/** What an open round shows of the handoff. */
export const handoffBody = (handoff: Handoff): HandoffBody => {
  const { did, evidence, concerns, deviations, findings, attachments } = handoff;
  return { did, evidence, concerns, deviations, findings, attachments, report: reportIn(handoff) };
};

/** The report a done handoff delivered, and the file it was saved to; null for any other handoff. */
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

/** A handoff as an agent wrote it, stored whole. */
export const handoffReportSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("done"), summary: summarySchema, ...stored, delivery: deliverySchema }),
  z.object({ status: z.enum(["blocked", "gave-up"]), summary: summarySchema, ...stored }),
]);
export type HandoffReport = z.infer<typeof handoffReportSchema>;

/**
 * A handoff as its agent gave it, before it is stored: a report has no file yet, since the plugin
 * picks where it goes as it stores the handoff (report-file.ts), and its attachments still carry
 * their bytes, which the store moves into attachment_files as it stores the handoff.
 */
export type GivenReport = Copied<
  | Exclude<HandoffReport, { status: "done" }>
  | (Omit<Extract<HandoffReport, { status: "done" }>, "delivery"> & { delivery: z.infer<typeof commitDeliverySchema> | z.infer<typeof givenReportSchema> })
>;

/** Who made a handoff, when, and in which turn: `turnSeq` is the sequence of the `turn/started` event of the turn it was made in. */
type Made = { id: HandoffId; coordinatorId: CoordinatorId; issueId: IssueId; agentId: AgentId; at: number; turnSeq: number };

/**
 * The latest turn of its thread the handoff stands through: its own turn as stored, a later one
 * once that turn's end was judged to leave its code unchanged (turn-end.ts), null once a later turn
 * was judged to change it or a later handoff of its agent replaced it, which it never comes back
 * from. why on the handoff's row: it is memory of what the plugin saw about this handoff, written
 * and read with it.
 */
type Standing = { standsThrough: number | null };

/** An agent's handoff as made, before the store keeps it standing through its own turn. */
export type NewHandoff = Made & HandoffReport;

/** An agent's handoff, as stored. */
export type Handoff = NewHandoff & Standing;

/** A handoff and the check made of it (null: none was). */
export type Handed = { handoff: Handoff; check: Check | null };

/** An agent's handoff, as given and not stored yet. */
export type GivenHandoff = Made & GivenReport;

/**
 * The handoff an agent of an issue of `kind` gave, as its report, or why it isn't one: a done
 * handoff names what its kind delivers, and whatever else it names is dropped, not refused (a
 * research agent's commit is not its result). Its attachments are the tool's to copy in (copy-in.ts).
 */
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

/** A done handoff that delivered a commit: the only handoff whose later turns are judged by its code. */
type JudgedReport = Extract<HandoffReport, { status: "done" }> & { delivery: { kind: "commit"; headSha: string } };

/**
 * Whether later turns of the handoff are judged by its code: a done handoff that delivered a commit.
 * why no other: a later turn after a blocked or gave-up one can mean the blocker was answered, and a
 * research report is read whole, not judged by a tree.
 */
export const isJudged = (report: HandoffReport): report is JudgedReport => report.status === "done" && report.delivery.kind === "commit";

/**
 * Where a handoff stands against its thread's latest turn (`latestTurnSeq`, null when bb lists none):
 * - current: no turn since the last one it was judged to stand through;
 * - unjudged: a done handoff of a commit, with a later turn whose end isn't judged yet; it still
 *   places its issue, as nothing says its code changed, but nothing is decided on it that the code
 *   could change: no fix round goes back, no reviewer or verifier starts (verify.ts);
 * - ended: a later turn changed its code, or for any other handoff, its thread started another turn.
 */
export type Currency = "current" | "unjudged" | "ended";

export function currencyOf(handoff: Handoff, latestTurnSeq: number | null): Currency {
  if (handoff.standsThrough === null) return "ended";
  if (latestTurnSeq === null || latestTurnSeq <= handoff.standsThrough) return "current";
  return isJudged(handoff) ? "unjudged" : "ended";
}

/** What a turn's end left of a done handoff: it stands, or it no longer does, with why in words, which the manager's catch-up quotes. */
export type TurnLeft = { stands: true } | { voided: string };

/**
 * What a turn's end left of a done handoff of a commit (`handed`, with its check), from the read of
 * its agent's environment made once that turn ended: it stands when the read shows the handoff's
 * commit on a clean tree; else it is voided.
 * why its check's settlement first: once the verifier's findings went back, the agent owes a new
 * handoff, so a turn that ends without one never leaves the old one standing, whatever its code
 * (else the issue would read "Fixing its verifier's findings" with nobody told), unless the manager
 * accepted that failure: then nothing is owed, and its code decides, so a repeat of the same commit
 * is still refused (check.ts repeatedCheck) and can't replace the accept. why `unlessAccepted` and
 * `byCode` with such a void: `handed` was read before the environment was, and the manager may
 * accept that check meanwhile, so the store checks the accept as it writes the void
 * (checks-store.ts voidHandoff), and the code's own judgment decides instead when it was.
 * why fail closed on a read that can't tell: a stand nobody proved would show unchecked code as
 * checked; a void costs one wake of the manager, as any turn without a handoff did before.
 */
export function turnEndOf({ handoff, check }: Handed, read: CheckoutRead): TurnLeft | { voided: string; unlessAccepted: CheckId; byCode: TurnLeft } {
  // why throw: currencyOf calls no other handoff unjudged, and only an unjudged one is judged.
  if (!isJudged(handoff)) throw new Error(`The handoff ${handoff.id} is not a done handoff of a commit, so no turn's end judges it.`);
  const byCode = codeLeft(handoff.delivery.headSha, read);
  if (check?.verdict.state === "returned" && check.verdict.settlement.kind === "sent-back" && check.acceptedAt === null) {
    return { voided: "its verifier's findings went back to it, and it ended a turn without handing off again", unlessAccepted: check.id, byCode };
  }
  return byCode;
}

/** What a turn's end left of a done handoff of `headSha`, judged by its code alone, as the read of its environment shows it. */
function codeLeft(headSha: string, read: CheckoutRead): TurnLeft {
  if (read.kind === "unread") return { voided: `bb's git plugin couldn't read its environment as the turn ended (${read.reason}), so its code isn't known to be unchanged` };
  const problems = checkoutProblems(headSha, read.checkout);
  return problems.length === 0 ? { stands: true } : { voided: problems.join("; ") };
}
