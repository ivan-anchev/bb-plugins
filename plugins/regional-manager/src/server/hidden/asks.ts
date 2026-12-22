// What a hidden thread's provider asks a person, settled at once. A verifier's or a reviewer's ask,
// whatever it is: its regional manager hears of it only through its verdict, and an ask left pending
// holds its turn active, so the check would wait for a verdict that never comes (seen live: a codex
// verifier's GitHub connector asking to reconnect, thr_e7hmzb5wjd); it is declined, and the thread
// says in its verdict or findings what it couldn't check. And a question, only, in a chat manager's
// work thread, which the user never reads (chat/work-asks.ts): answered with what to do instead.
import { z } from "zod";
import { messageOf } from "../../error-text.ts";
import type { CheckerRole } from "../../model/role.ts";
import { isNamespaced, questionOf, type InteractionPayload } from "../../model/interaction.ts";

/** A pending ask as bb lists it; `origin` says whose it is (a provider's, or a plugin's with its renderer), parsed where it matters. */
type Pending = { id: string; status: string; origin?: unknown; payload: InteractionPayload };

type Target = { threadId: string; interactionId: string };

/** An answer to each of a question's parts, as a person's free text. */
type FreeTextAnswers = Record<string, { selected: string[]; freeText: string }>;

/** The answer a hidden thread's question gets, in place of a person's. */
const NOBODY_ANSWERS: Record<CheckerRole["kind"], string> = {
  verifier: "Nobody answers a verifier: go on without an answer, and say in your verdict what you couldn't check because of it.",
  reviewer: "Nobody answers a reviewer: go on without an answer, and say in your findings what you couldn't check because of it.",
};

/** The part of bb declining uses: a thread's interactions, and each way it takes a no. */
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

/** One ask the plugin declined: what it asked, and bb's refusal to take the no (null: taken). */
type Declined = { asked: string; refused: string | null };

/** Declines every ask pending in the thread of a `who`, each as its kind takes a no (see declineOne). */
export async function declineAsks(bb: AsksBb, threadId: string, who: CheckerRole["kind"]): Promise<Declined[]> {
  return settleEach((await pendingIn(bb, threadId)).map(({ id, payload }) => ({ payload, settle: () => declineOne(bb, { threadId, interactionId: id }, payload, NOBODY_ANSWERS[who]) })));
}

/**
 * Answers every question pending in the thread with `text`, as a person's free text: a provider's own
 * question (Claude Code's), and Codex's question form, which bb's Codex plugin passes to the model as
 * a message only when it is submitted. Leaves every other ask, an approval included, to whoever reads
 * the thread. What it answered: none when nothing pending was a question.
 */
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

/** The thread's asks still pending. */
async function pendingIn(bb: AsksBb, threadId: string): Promise<Pending[]> {
  return (await bb.sdk.threads.interactions.list({ threadId })).filter(({ status }) => status === "pending");
}

/** An ask, and how the plugin settles it. */
type Settling = { payload: InteractionPayload; settle(): Promise<unknown> };

/** Settles each ask, saying what each asked and bb's refusal to take it (null: taken). */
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

/** Codex's question form as bb's Codex plugin raises it (provider-codex/async-question): its questions, numbered question-1, question-2… by place. */
const codexQuestionSchema = z.object({
  origin: z.object({ kind: z.literal("plugin"), pluginId: z.literal("provider-codex"), rendererId: z.literal("async-question") }),
  payload: z.object({ kind: z.literal("plugin"), data: z.object({ questions: z.array(z.unknown()).min(1) }) }),
});

/**
 * Says no to one ask. why each its own way: bb takes a cancel only for an ask a plugin raised
 * (seen live: "Plugin interaction expected" for a Claude Code question). An approval is denied, as
 * "don't run it". A question is answered that nobody answers, as a person's free text, since it
 * has no "no" of its own. A provider's own request (codex's MCP elicitation, a connector's
 * sign-in) is answered as MCP declines one.
 */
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
      // why cancel an ask newer than this plugin's SDK: its fields are unknown, and a refusal ends the check, naming it.
      payload satisfies never;
      return interactions.cancel(target);
  }
}
