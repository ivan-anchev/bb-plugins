// A question on no issue as the manager's chat shows it: one note, its context as the line the user
// reads and its details and each option's folded under it, then bb's own question card, with the
// one-line question, each option by its label (the recommended one says so) and the user's own
// words always. The card is
// parsed against bb's own schema before bb sees it: bb stores a card it then can't read, and that
// row blocks the chat for good (BBP-242). And the user's answer read back from the card.
import type { experimental_PluginServerBridgeHost as Host } from "@get-bb/plugin-sdk";
import { interactionRequestPayloadSchema } from "@get-bb/plugin-sdk/provider-bridge";
import type { Decision } from "../../../model/decision.ts";
import type { InteractionPayload } from "../../../model/interaction.ts";
import { inlinedReferences } from "../../../model/markdown.ts";
import { fallbackNote, noteOfRefused, parsedWritten, type Written } from "../../../model/chat/note.ts";

/** bb's card, as the desk asks for it, and the user's answer to it. */
type CardPayload = Parameters<Host["requestInteraction"]>[0]["payload"];
type CardAnswer = Awaited<ReturnType<Host["requestInteraction"]>>;
type SchemaError = NonNullable<ReturnType<typeof interactionRequestPayloadSchema.safeParse>["error"]>;

/** What of a question its card shows. */
type Asked = Pick<Decision, "question" | "options" | "recommended">;

/** The id of the card's one question: the user's answer comes back under it. */
const QUESTION_ID = "answer";

/** The question as bb's card; or why bb's schema refuses it, in a line per problem. */
export function cardOf(asked: Asked): { payload: CardPayload } | { refused: string } {
  const parsed = interactionRequestPayloadSchema.safeParse(payloadOf(asked));
  return parsed.success ? { payload: parsed.data } : { refused: refusalText(parsed.error) };
}

/** Whether a card bb lists is this question's, as cardOf drew it. */
export function isCardOf(payload: InteractionPayload, { question }: Pick<Decision, "question">): boolean {
  return payload.kind === "user_question" && payload.questions.length === 1 && payload.questions[0]?.id === QUESTION_ID && payload.questions[0].prompt === question;
}

/**
 * The note above the card: the question's context as its summary, with its details and each
 * option's details under its label folded under it, so nothing the board's card shows is lost; null
 * when the card says it all. A context that won't show as one line, asked before the chat took one,
 * shows its lead sentence, all of it folded (note.ts noteOfRefused). why each field's references
 * written inline first: each is a Markdown document of its own, and joined, a link reference one
 * defines would capture another's link of the same name.
 */
export function contextNote({ context, details, options, recommended }: Pick<Decision, "context" | "details" | "options" | "recommended">): Written | null {
  const optionDetails = options.flatMap(({ label, details }) => (details === null ? [] : [`**${label}**${label === recommended ? " (recommended)" : ""}\n\n${inlinedReferences(details)}`]));
  const parts = [...(details === null ? [] : [inlinedReferences(details)]), ...optionDetails];
  const folded = parts.length === 0 ? null : parts.join("\n\n");
  if (context === null) return folded === null ? null : fallbackNote(folded);
  const summary = inlinedReferences(context);
  // why the context alone is checked: crew_ask_user accepted it as one line, and what folds under it has no bearing on how it shows.
  const oneLine = !("refused" in parsedWritten({ summary, visual: null, details: null }, "context"));
  return oneLine ? { summary, visual: null, details: folded } : noteOfRefused({ summary: context, visual: null, details: folded });
}

/** The user's answer as the decision stores it: the option they picked, by its label, or their own words; null: the card holds neither. */
export function answerText({ options }: Pick<Decision, "options">, answer: CardAnswer): string | null {
  if (!("kind" in answer) || answer.kind !== "user_answer") return null;
  const given = answer.answers[QUESTION_ID];
  if (given === undefined) return null;
  const picked = options.find((_, at) => given.selected.includes(valueOf(at)));
  if (picked !== undefined) return picked.label;
  const words = given.freeText?.trim() ?? "";
  return words === "" ? null : words;
}

/** The user's answer to a card, given by the plugin itself as `words`: how a card closes once its question is settled elsewhere. */
export const closingAnswer = (words: string) => ({ kind: "user_answer" as const, answers: { [QUESTION_ID]: { selected: [], freeText: words } } });

// ------------------------------------------------------------------ layer 2

function payloadOf({ question, options, recommended }: Asked) {
  return {
    kind: "user_question",
    questions: [
      {
        id: QUESTION_ID,
        prompt: question,
        multiSelect: false,
        allowFreeText: true,
        required: true,
        options: options.map(({ label }, at) => ({ value: valueOf(at), label, ...(label === recommended ? { description: "Recommended" } : {}) })),
      },
    ],
  };
}

/** An option's value on the card: its place, read back to its label. */
const valueOf = (at: number): string => `option-${at + 1}`;

/**
 * bb's refusal of the card, a line per problem. why the user question's branch alone: bb's schema
 * is a union of a user question and a plugin's form, and only the first is what the card meant.
 */
function refusalText(error: SchemaError): string {
  const issues = error.issues.flatMap((issue) => (issue.code === "invalid_union" ? (issue.errors.find((branch) => !branch.some(({ path }) => path[0] === "kind")) ?? []) : [issue]));
  return issues.map(({ message }) => `- ${message}`).join("\n");
}
