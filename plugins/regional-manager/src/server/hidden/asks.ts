import { z } from "zod";
import { messageOf } from "../../error-text.ts";
import type { CheckerRole } from "../../model/role.ts";
import { isNamespaced, questionOf, type InteractionPayload } from "../../model/interaction.ts";

type Pending = { id: string; status: string; origin?: unknown; payload: InteractionPayload };

type Target = { threadId: string; interactionId: string };

type FreeTextAnswers = Record<string, { selected: string[]; freeText: string }>;

const NOBODY_ANSWERS: Record<CheckerRole["kind"], string> = {
  verifier: "Nobody answers a verifier: go on without an answer, and say in your verdict what you couldn't check because of it.",
  reviewer: "Nobody answers a reviewer: go on without an answer, and say in your findings what you couldn't check because of it.",
};

export type AsksBb = {
  sdk: {
    threads: {
      interactions: {
        list(args: { threadId: string }): Promise<Pending[]>;
        resolve(args: Target & { resolution: { decision: "deny" } | { kind: "user_answer"; answers: FreeTextAnswers } }): Promise<unknown>;
        respond(args: Target & { value: { action: "decline" } | { answers: FreeTextAnswers } }): Promise<unknown>;
        cancel(args: Target): Promise<unknown>;
      };
    };
  };
};

type Declined = { asked: string; refused: string | null };

export async function declineAsks(bb: AsksBb, threadId: string, who: CheckerRole["kind"]): Promise<Declined[]> {
  return settleEach((await pendingIn(bb, threadId)).map(({ id, payload }) => ({ payload, settle: () => declineOne(bb, { threadId, interactionId: id }, payload, NOBODY_ANSWERS[who]) })));
}

export async function answerQuestions(bb: AsksBb, threadId: string, text: string): Promise<Declined[]> {
  const { interactions } = bb.sdk.threads;
  return settleEach(
    (await pendingIn(bb, threadId)).flatMap((ask): Settling[] => {
      const target = { threadId, interactionId: ask.id };
      if (ask.payload.kind === "user_question") {
        const answers = freeText(ask.payload.questions.map(({ id }) => id), text);
        return [{ payload: ask.payload, settle: () => interactions.resolve({ ...target, resolution: { kind: "user_answer", answers } }) }];
      }
      const codex = codexQuestionSchema.safeParse(ask);
      if (!codex.success) return [];
      const answers = freeText(codex.data.payload.data.questions.map((_, i) => `question-${i + 1}`), text);
      return [{ payload: ask.payload, settle: () => interactions.respond({ ...target, value: { answers } }) }];
    }),
  );
}

async function pendingIn(bb: AsksBb, threadId: string): Promise<Pending[]> {
  return (await bb.sdk.threads.interactions.list({ threadId })).filter(({ status }) => status === "pending");
}

type Settling = { payload: InteractionPayload; settle(): Promise<unknown> };

function settleEach(asks: readonly Settling[]): Promise<Declined[]> {
  return Promise.all(
    asks.map(async ({ payload, settle }): Promise<Declined> => {
      const asked = questionOf(payload);
      try {
        await settle();
        return { asked, refused: null };
      } catch (error) {
        return { asked, refused: messageOf(error) };
      }
    }),
  );
}

const freeText = (ids: readonly string[], text: string): FreeTextAnswers => Object.fromEntries(ids.map((id) => [id, { selected: [], freeText: text }]));

const codexQuestionSchema = z.object({
  origin: z.object({ kind: z.literal("plugin"), pluginId: z.literal("provider-codex"), rendererId: z.literal("async-question") }),
  payload: z.object({ kind: z.literal("plugin"), data: z.object({ questions: z.array(z.unknown()).min(1) }) }),
});

function declineOne(bb: AsksBb, target: Target, payload: InteractionPayload, nobodyAnswers: string): Promise<unknown> {
  const { interactions } = bb.sdk.threads;
  switch (payload.kind) {
    case "approval":
      return interactions.resolve({ ...target, resolution: { decision: "deny" } });
    case "user_question":
      return interactions.resolve({ ...target, resolution: { kind: "user_answer", answers: freeText(payload.questions.map(({ id }) => id), nobodyAnswers) } });
    case "plugin":
      return interactions.cancel(target);
    default:
      if (isNamespaced(payload)) return interactions.respond({ ...target, value: { action: "decline" } });
      payload satisfies never;
      return interactions.cancel(target);
  }
}
