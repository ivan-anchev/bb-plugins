import { z } from "zod";
import { agentIdSchema } from "./agent/agent.ts";
import { commentIdSchema } from "./feed/comment-id.ts";
import { issueIdSchema, type IssueId } from "./issue/issue.ts";
import { countedLength, mermaidDiagrams, replacedImages, type MarkdownImage } from "./markdown.ts";
import { ONE_LINE } from "./one-line.ts";

export const decisionIdSchema = z.string().regex(/^d[1-9][0-9]*$/, "A decision id is d1, d2 and so on").brand<"decisionId">();
export type DecisionId = z.infer<typeof decisionIdSchema>;

export const questionSchema = z.string().trim().min(1).max(500).regex(ONE_LINE, "A question is one line");

const MAX_DETAILS_CHARS = 3_000;
const MAX_ALL_DETAILS_CHARS = 8_000;
const MAX_CONTEXT_CHARS = 4_000;
const MAX_OPTION_DIAGRAM_CHARS = 1_500;

const markdownSchema = (what: string, max: number, maxDiagram: number | null) =>
  z
    .string()
    .trim()
    .min(1, `${capitalized(what)} can't be empty; leave it out instead`)
    .superRefine((text, ctx) => {
      const length = countedLength(text);
      if (length > max) ctx.addIssue({ code: "custom", message: `The limit for ${what} is ${count(max)} characters, not counting an image's link; this is ${count(length)}` });
      const diagrams = mermaidDiagrams(text);
      if (diagrams.length > 1) ctx.addIssue({ code: "custom", message: `The limit is one \`\`\`mermaid diagram in ${what}; this has ${diagrams.length}` });
      if (maxDiagram === null) return;
      for (const diagram of diagrams.filter((each) => each.length > maxDiagram)) {
        ctx.addIssue({ code: "custom", message: `The limit for a \`\`\`mermaid diagram in ${what} is ${count(maxDiagram)} characters; this one has ${count(diagram.length)}` });
      }
    });

const count = (n: number): string => n.toLocaleString("en-US");
const capitalized = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export const contextSchema = markdownSchema("a question's context", MAX_CONTEXT_CHARS, null);

const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(80, { error: ({ input }) => `The limit for an option's label is 80 characters; this is ${count(String(input).length)}` })
  .regex(ONE_LINE, "An option is one line");
const detailsSchema = markdownSchema("an option's details", MAX_DETAILS_CHARS, MAX_OPTION_DIAGRAM_CHARS);

const optionSchema = z.object({ label: z.string(), details: z.string().nullable() });
export type Option = z.infer<typeof optionSchema>;

export const labelsOf = (options: readonly Option[]): string[] => options.map(({ label }) => label);

export const quotedLabels = (options: readonly Option[]): string => options.map(({ label }) => `"${label}"`).join(", ");

const askedOptionSchema = z
  .union([labelSchema, z.object({ label: labelSchema, details: detailsSchema.optional() })])
  .transform((option): Option => (typeof option === "string" ? { label: option, details: null } : { label: option.label, details: option.details ?? null }));

export const optionsSchema = z
  .array(askedOptionSchema)
  .max(5)
  .refine((options) => new Set(labelsOf(options)).size === options.length, "Each option must differ from the others")
  .superRefine((options, ctx) => {
    const length = options.reduce((sum, { details }) => sum + (details === null ? 0 : countedLength(details)), 0);
    if (length > MAX_ALL_DETAILS_CHARS) ctx.addIssue({ code: "custom", message: `The limit for all options' details together is ${count(MAX_ALL_DETAILS_CHARS)} characters, not counting an image's link; these are ${count(length)}` });
  }, { when: ({ issues }) => issues.length === 0 });

export const MAX_ANSWER_CHARS = 5_000;
export const answerSchema = z.string().trim().min(1).max(MAX_ANSWER_CHARS);

export const withdrawalReasonSchema = z.string().trim().min(1).max(200).regex(ONE_LINE, "A reason is one line");

export const answerSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("feed") }),
  z.object({ kind: z.literal("chat") }),
  z.object({ kind: z.literal("comment"), commentId: commentIdSchema }),
]);
export type AnswerSource = z.infer<typeof answerSourceSchema>;

export const outcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answered"), text: z.string(), source: answerSourceSchema, at: z.number() }),
  z.object({ kind: z.literal("withdrawn"), reason: z.string(), at: z.number() }),
]);
export type Outcome = z.infer<typeof outcomeSchema>;
type Answered = Extract<Outcome, { kind: "answered" }>;

export const decisionSchema = z.object({
  id: decisionIdSchema,
  issueId: issueIdSchema.nullable(),
  question: z.string(),
  context: z.string().nullable(),
  details: z.string().nullable(),
  options: z.array(optionSchema),
  recommended: z.string().nullable(),
  askedAt: z.number(),
  outcome: outcomeSchema.nullable(),
  cap: z.number().int().min(1).nullable(),
  askedBy: agentIdSchema.nullable(),
});
export type Decision = z.infer<typeof decisionSchema>;

export type NewDecision = Pick<Decision, "question" | "context" | "details" | "options" | "recommended" | "cap" | "issueId" | "askedBy">;

export type OpenDecision = Decision & { outcome: null };
export const isOpen = <Settles extends Pick<Decision, "outcome">>(decision: Settles): decision is Settles & { outcome: null } => decision.outcome === null;

export const answerOf = ({ outcome }: Pick<Decision, "outcome">): Answered | null => (outcome?.kind === "answered" ? outcome : null);

export const decisionTextSchema = z.string().trim().min(1).max(2_000);

export const issueDecisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asked"), id: decisionIdSchema, question: z.string(), context: decisionSchema.shape.context, options: decisionSchema.shape.options, recommended: decisionSchema.shape.recommended, at: z.number(), outcome: decisionSchema.shape.outcome, cap: decisionSchema.shape.cap, askedBy: decisionSchema.shape.askedBy }),
  z.object({ kind: z.literal("recorded"), text: z.string(), at: z.number() }),
]);
export type IssueDecision = z.infer<typeof issueDecisionSchema>;
export type AskedDecision = Extract<IssueDecision, { kind: "asked" }>;
export type RecordedDecision = Extract<IssueDecision, { kind: "recorded" }>;

export function issueDecisions(asked: readonly Decision[], recorded: readonly RecordedDecision[]): IssueDecision[] {
  const questions = asked.map(({ id, question, context, options, recommended, askedAt, outcome, cap, askedBy }) => ({ kind: "asked", id, question, context, options, recommended, at: askedAt, outcome, cap, askedBy }) as const);
  return [...questions, ...recorded].sort((a, b) => a.at - b.at);
}

export function decisionsText(decisions: readonly IssueDecision[]): string {
  const items = decisions.map((decision) => `- ${timeOf(decision.at)}: ${indented(decisionEntryText(decision))}`);
  return ["Oldest first; where two disagree, the later one wins.", items.join("\n")].join("\n\n");
}

export function decisionEntryText(decision: IssueDecision): string {
  switch (decision.kind) {
    case "asked": {
      const { id, question, context, recommended, outcome, askedBy } = decision;
      const advised = recommended === null ? "" : ` The recommended option was "${recommended}".`;
      const chosen = chosenOption(decision);
      return [
        `${askedBy === null ? "" : `${askedBy} `}asked the user (${id}): ${question}${advised} ${outcomeText(outcome)}`,
        ...(context === null ? [] : [`The context given with the question:\n\n${imagesAsText(context)}`]),
        ...(chosen === null || chosen.details === null ? [] : [`The details of the option they chose, "${chosen.label}":\n\n${imagesAsText(chosen.details)}`]),
      ].join("\n\n");
    }
    case "recorded":
      return decision.text;
    default:
      return decision satisfies never;
  }
}

const chosenOption = (decision: Pick<AskedDecision, "options" | "outcome">): Option | null => {
  const answer = answerOf(decision);
  if (answer === null) return null;
  return decision.options.find(({ label }) => label === answer.text) ?? null;
};

const imagesAsText = (text: string): string => replacedImages(text, (image) => `[Image: ${imageWords(image)}]`);

const imageWords = (image: MarkdownImage): string => {
  const alt = cellSafe(image.alt);
  const name = image.kind === "inline" && image.title !== null ? cellSafe(image.title) : null;
  if (name === null) return alt;
  return alt === "" ? name : `${alt} (${name})`;
};

const cellSafe = (text: string): string => text.replace(/\|/g, "\\|");

function outcomeText(outcome: Outcome | null): string {
  if (outcome === null) return "Not answered yet.";
  switch (outcome.kind) {
    case "answered":
      return `They answered${outcome.source.kind === "feed" ? "" : ` ${sourceText(outcome.source)}`} at ${timeOf(outcome.at)}: ${outcome.text}`;
    case "withdrawn":
      return `Withdrawn at ${timeOf(outcome.at)}, unanswered: ${outcome.reason}`;
    default:
      return outcome satisfies never;
  }
}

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

const indented = (text: string): string => text.replace(/\n/g, "\n  ");
