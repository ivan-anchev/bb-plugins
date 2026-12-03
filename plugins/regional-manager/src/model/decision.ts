// A decision the coordinating thread put to the user with crew_ask_user: its question, the options
// it offered (none: the user answers in their own words), when it asked, and how it was settled: the
// user's answer, given in its card or elsewhere, or the thread's withdrawal of it as moot. The
// question and options are the thread's own words, or at an issue's cap the plugin's (rounds/cap.ts),
// so its doorbell may quote the question; an answer is the user's, and one given in the card reaches
// the thread only through crew_catch_up. A question naming an issue stays among that issue's
// decisions, with those the thread recorded on it.
import { z } from "zod";
import { commentIdSchema } from "./feed/comment-id.ts";
import { issueIdSchema, type IssueId } from "./issue/issue.ts";
import { ONE_LINE } from "./one-line.ts";

/** A decision's id: `d1`, `d2`… across every coordinating thread, never reused. */
export const decisionIdSchema = z.string().regex(/^d[1-9][0-9]*$/, "A decision id is d1, d2 and so on").brand<"decisionId">();
export type DecisionId = z.infer<typeof decisionIdSchema>;

export const questionSchema = z.string().trim().min(1).max(500).regex(ONE_LINE, "A question is one line");

/** Each option is a row in its question's card, so one short line; two alike would be one choice. */
export const optionsSchema = z
  .array(z.string().trim().min(1).max(80).regex(ONE_LINE, "An option is one line"))
  .max(5)
  .refine((options) => new Set(options).size === options.length, "Each option must differ from the others");

/** The longest answer the board takes in the user's own words. */
export const MAX_ANSWER_CHARS = 5_000;
export const answerSchema = z.string().trim().min(1).max(MAX_ANSWER_CHARS);

/** Why the regional manager withdrew a question, in one line. */
export const withdrawalReasonSchema = z.string().trim().min(1).max(200).regex(ONE_LINE, "A reason is one line");

/**
 * Where the user gave an answer: in the question's card in its issue's feed; in the regional
 * manager's thread, which recorded it; or in one of the user's comments on the question's issue,
 * which the manager recorded it from.
 */
export const answerSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("feed") }),
  z.object({ kind: z.literal("chat") }),
  z.object({ kind: z.literal("comment"), commentId: commentIdSchema }),
]);
export type AnswerSource = z.infer<typeof answerSourceSchema>;

/**
 * How a question was settled, and when: the user's answer, with where they gave it; or withdrawn by
 * the regional manager as moot, with why. Either takes it off Needs you for good.
 */
export const outcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answered"), text: z.string(), source: answerSourceSchema, at: z.number() }),
  z.object({ kind: z.literal("withdrawn"), reason: z.string(), at: z.number() }),
]);
export type Outcome = z.infer<typeof outcomeSchema>;
export type Answered = Extract<Outcome, { kind: "answered" }>;

/**
 * A decision as the board and crew_catch_up read it: the issue it flags Needs you until it is
 * settled (null: none), and how it was settled (`outcome`), null until it is. `cap`: for
 * a question the plugin itself asked at the issue's cap of failed verdicts (rounds/cap.ts), the
 * count it asked at; null for one the regional manager asked with crew_ask_user. `recommended`: the
 * option the regional manager recommended, null for none, and always for the plugin's own question.
 * `issueId` is null only for a question asked before crew_ask_user required an issue.
 */
export const decisionSchema = z.object({
  id: decisionIdSchema,
  issueId: issueIdSchema.nullable(),
  question: z.string(),
  options: z.array(z.string()),
  recommended: z.string().nullable(),
  askedAt: z.number(),
  outcome: outcomeSchema.nullable(),
  cap: z.number().int().min(1).nullable(),
});
export type Decision = z.infer<typeof decisionSchema>;

/** A question as it is put to the user, before it has an id: every new one names the issue it is about. */
export type NewDecision = Pick<Decision, "question" | "options" | "recommended" | "cap"> & { issueId: IssueId };

/** A decision not settled yet: it sits under Needs you until the user answers it or the manager withdraws it. */
export type OpenDecision = Decision & { outcome: null };
export const isOpen = <Settles extends Pick<Decision, "outcome">>(decision: Settles): decision is Settles & { outcome: null } => decision.outcome === null;

/** The user's answer to a decision; null while it is open, or once withdrawn. */
export const answerOf = ({ outcome }: Pick<Decision, "outcome">): Answered | null => (outcome?.kind === "answered" ? outcome : null);

/** A decision the regional manager records on an issue with issue_update: what was decided and why, in a line or a few. */
export const decisionTextSchema = z.string().trim().min(1).max(2_000);

/**
 * One of an issue's decisions: a question put to the user about it, with crew_ask_user or by the
 * plugin at its cap (`cap`, as Decision has it), the options it offered and the one it recommended, and how it was settled
 * (null: not yet), or a decision the regional manager recorded on it. `at`: when it was asked, or recorded.
 */
export const issueDecisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asked"), id: decisionIdSchema, question: z.string(), options: z.array(z.string()), recommended: decisionSchema.shape.recommended, at: z.number(), outcome: decisionSchema.shape.outcome, cap: decisionSchema.shape.cap }),
  z.object({ kind: z.literal("recorded"), text: z.string(), at: z.number() }),
]);
export type IssueDecision = z.infer<typeof issueDecisionSchema>;
export type AskedDecision = Extract<IssueDecision, { kind: "asked" }>;
export type RecordedDecision = Extract<IssueDecision, { kind: "recorded" }>;

/** The issue's decisions, its one list, oldest first: every question put to the user naming it, answered or not, and every decision recorded on it. */
export function issueDecisions(issueId: IssueId, asked: readonly Decision[], recorded: readonly RecordedDecision[]): IssueDecision[] {
  const questions = asked.filter((decision) => decision.issueId === issueId).map(({ id, question, options, recommended, askedAt, outcome, cap }) => ({ kind: "asked", id, question, options, recommended, at: askedAt, outcome, cap }) as const);
  return [...questions, ...recorded].sort((a, b) => a.at - b.at);
}

/** The issue's decisions as issue_read and an agent's first message show them: how to read them, then one list item each, oldest first. */
export function decisionsText(decisions: readonly IssueDecision[]): string {
  const items = decisions.map((decision) => `- ${timeOf(decision.at)}: ${indented(decisionEntryText(decision))}`);
  return ["Oldest first; where two disagree, the later one wins.", items.join("\n")].join("\n\n");
}

/** One decision in words, as issue_read's list gives it after its time: issue_search quotes a decision that matched in these words. */
export function decisionEntryText(decision: IssueDecision): string {
  switch (decision.kind) {
    case "asked": {
      const { id, question, recommended, outcome } = decision;
      const advised = recommended === null ? "" : ` The recommended option was "${recommended}".`;
      return `asked the user (${id}): ${question}${advised} ${outcomeText(outcome)}`;
    }
    case "recorded":
      return decision.text;
    default:
      return decision satisfies never;
  }
}

/** How a question was settled, as its decision entry ends. */
function outcomeText(outcome: Outcome | null): string {
  if (outcome === null) return "Not answered yet.";
  switch (outcome.kind) {
    case "answered":
      // why no place for one given in its card: that is where a question is answered.
      return `They answered${outcome.source.kind === "feed" ? "" : ` ${sourceText(outcome.source)}`} at ${timeOf(outcome.at)}: ${outcome.text}`;
    case "withdrawn":
      return `Withdrawn at ${timeOf(outcome.at)}, unanswered: ${outcome.reason}`;
    default:
      return outcome satisfies never;
  }
}

/** Where the user answered, as a phrase after "answered": "in its card", "in chat", "in comment m4". */
export function sourceText(source: AnswerSource): string {
  switch (source.kind) {
    case "feed":
      return "in its card";
    case "chat":
      return "in chat";
    case "comment":
      return `in comment ${source.commentId}`;
    default:
      return source satisfies never;
  }
}

const timeOf = (at: number): string => new Date(at).toISOString();

/** Text whose later lines sit under its list item. */
const indented = (text: string): string => text.replace(/\n/g, "\n  ");
