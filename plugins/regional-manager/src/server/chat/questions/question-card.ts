import type { experimental_PluginServerBridgeHost as Host } from "@get-bb/plugin-sdk";
import { interactionRequestPayloadSchema } from "@get-bb/plugin-sdk/provider-bridge";
import type { Decision } from "../../../model/decision.ts";
import type { InteractionPayload } from "../../../model/interaction.ts";
import { inlinedReferences } from "../../../model/markdown.ts";
import { fallbackNote, noteOfRefused, parsedWritten, type Written } from "../../../model/chat/note.ts";

type CardPayload = Parameters<Host["requestInteraction"]>[0]["payload"];
type CardAnswer = Awaited<ReturnType<Host["requestInteraction"]>>;
type SchemaError = NonNullable<ReturnType<typeof interactionRequestPayloadSchema.safeParse>["error"]>;

type Asked = Pick<Decision, "question" | "options" | "recommended">;

const QUESTION_ID = "answer";

export function cardOf(asked: Asked): { payload: CardPayload } | { refused: string } {
  const parsed = interactionRequestPayloadSchema.safeParse(payloadOf(asked));
  return parsed.success ? { payload: parsed.data } : { refused: refusalText(parsed.error) };
}

export function isCardOf(payload: InteractionPayload, { question }: Pick<Decision, "question">): boolean {
  return payload.kind === "user_question" && payload.questions.length === 1 && payload.questions[0]?.id === QUESTION_ID && payload.questions[0].prompt === question;
}

export function contextNote({ context, details, options, recommended }: Pick<Decision, "context" | "details" | "options" | "recommended">): Written | null {
  const optionDetails = options.flatMap(({ label, details }) => (details === null ? [] : [`**${label}**${label === recommended ? " (recommended)" : ""}\n\n${inlinedReferences(details)}`]));
  const parts = [...(details === null ? [] : [inlinedReferences(details)]), ...optionDetails];
  const folded = parts.length === 0 ? null : parts.join("\n\n");
  if (context === null) return folded === null ? null : fallbackNote(folded);
  const summary = inlinedReferences(context);
  const oneLine = !("refused" in parsedWritten({ summary, visual: null, details: null }, "context"));
  return oneLine ? { summary, visual: null, details: folded } : noteOfRefused({ summary: context, visual: null, details: folded });
}

export function answerText({ options }: Pick<Decision, "options">, answer: CardAnswer): string | null {
  if (!("kind" in answer) || answer.kind !== "user_answer") return null;
  const given = answer.answers[QUESTION_ID];
  if (given === undefined) return null;
  const picked = options.find((_, at) => given.selected.includes(valueOf(at)));
  if (picked !== undefined) return picked.label;
  const words = given.freeText?.trim() ?? "";
  return words === "" ? null : words;
}

export const closingAnswer = (words: string) => ({ kind: "user_answer" as const, answers: { [QUESTION_ID]: { selected: [], freeText: words } } });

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

const valueOf = (at: number): string => `option-${at + 1}`;

function refusalText(error: SchemaError): string {
  const issues = error.issues.flatMap((issue) => (issue.code === "invalid_union" ? (issue.errors.find((branch) => !branch.some(({ path }) => path[0] === "kind")) ?? []) : [issue]));
  return issues.map(({ message }) => `- ${message}`).join("\n");
}
