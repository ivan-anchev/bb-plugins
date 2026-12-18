// A question the manager asks in its chat: a decision on no issue (crew_ask_user with issue left
// out), shown as bb's own question card under its context, a note whose details fold (question-card.ts), and answered through
// the Board's one answer path (board/answer.ts), which wakes the manager. It holds no work turn, so
// the manager goes on, and nothing expires. One card at a time per manager, oldest first. A card set
// aside (Stop, its Cancel, a reload) leaves the question open under Needs you, and the chat its
// composer: its row shows it again, as the desk's recovery does for every open one, and as a chat
// opens for a question asked before it could show one (its start's chat still opening). A question settled elsewhere
// (answered in words, withdrawn) closes its card, and an answer that lost that race isn't stored.
import type { PluginLogger, PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { coordinatorContract } from "../../../contract.ts";
import { isOpen, type Decision, type DecisionId, type Outcome } from "../../../model/decision.ts";
import { clipped } from "../../../model/one-line.ts";
import type { InteractionPayload } from "../../../model/interaction.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import type { Answer } from "../../board/answer.ts";
import type { Store } from "../../store/store.ts";
import type { Relay } from "../relay.ts";
import { answerText, cardOf, closingAnswer, contextNote, isCardOf } from "./question-card.ts";

type QuestionsBb = {
  log: Pick<PluginLogger, "warn">;
  sdk: {
    threads: {
      interactions: {
        list(args: { threadId: string }): Promise<{ id: string; status: string; payload: InteractionPayload }[]>;
        resolve(args: { threadId: string; interactionId: string; resolution: ReturnType<typeof closingAnswer> }): Promise<unknown>;
      };
    };
  };
};

type Deps = {
  bb: QuestionsBb;
  store: Pick<Store, "coordinators" | "decisions" | "chat">;
  relay: Pick<Relay, "ask" | "notice" | "onOpened">;
  answer: Answer;
};

export type ChatQuestions = ReturnType<typeof createChatQuestions>;

export function createChatQuestions({ bb, store, relay, answer }: Deps) {
  /** The questions each manager's chat is to show, one card at a time, oldest first. */
  const requested = new Map<CoordinatorId, Set<DecisionId>>();
  /** Managers whose chat is showing its requested questions now. */
  const working = new Set<CoordinatorId>();
  /** The question each manager's chat shows a card for now. */
  const showing = new Map<CoordinatorId, DecisionId>();
  /** Questions shown now that the desk's recovery asked for again: their card, set aside by that reload, comes back. */
  const again = new Set<DecisionId>();
  /** Cards closing as their question was settled elsewhere, with the words the plugin closed each with. */
  const closing = new Map<DecisionId, string>();
  const warn = (what: string) => (error: unknown) => bb.log.warn(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  function requestsOf(id: CoordinatorId): Set<DecisionId> {
    const wanted = requested.get(id) ?? new Set<DecisionId>();
    requested.set(id, wanted);
    return wanted;
  }

  /** Asks the manager's chat to show the question's card, in its turn, oldest first. `reshow`: as the desk recovers, when its card may be shown now. */
  function present(id: CoordinatorId, decisionId: DecisionId, reshow = false): void {
    if (showing.get(id) === decisionId) return void (reshow && again.add(decisionId));
    requestsOf(id).add(decisionId);
    if (!working.has(id)) void work(id).catch(warn(`Could not show ${id}'s questions in its chat; they wait under Needs you`));
  }

  /**
   * Shows the manager's requested questions, oldest first, until none is left. why a card set aside
   * stops it: Stop gives the user the composer back, so the questions left wait for the next ask, a
   * press of a row, or a reload.
   */
  async function work(id: CoordinatorId): Promise<void> {
    working.add(id);
    try {
      for (let next = nextOf(id); next !== null; next = nextOf(id)) {
        const shown = await show(id, next);
        if (shown === "set-aside" && !again.delete(next.id)) return void requestsOf(id).delete(next.id);
        if (shown !== "set-aside") requestsOf(id).delete(next.id);
      }
    } finally {
      working.delete(id);
    }
  }

  /** The oldest open question on no issue the manager's chat is to show; null: none. Those settled meanwhile are dropped. */
  function nextOf(id: CoordinatorId): ChatQuestion | null {
    const wanted = requestsOf(id);
    const open = store.decisions(id).filter((decision): decision is ChatQuestion => isChatQuestion(decision) && wanted.has(decision.id));
    for (const decisionId of wanted) if (!open.some((decision) => decision.id === decisionId)) wanted.delete(decisionId);
    return open[0] ?? null;
  }

  /** The question's card until the user answers it ("answered", stored or not) or it is set aside; "unshown" when bb's card can't show it. */
  async function show(id: CoordinatorId, decision: ChatQuestion): Promise<"answered" | "set-aside" | "unshown"> {
    const card = cardOf(decision);
    if ("refused" in card) {
      bb.log.warn(`bb's card can't show ${decision.id}, so it waits under Needs you only:\n${card.refused}`);
      return "unshown";
    }
    showing.set(id, decision.id);
    const reply = await relay.ask(id, contextNote(decision), card.payload).finally(() => showing.delete(id));
    if (typeof reply === "string") return "set-aside";
    const text = answerText(decision, reply);
    const closedWith = closing.get(decision.id);
    closing.delete(decision.id);
    if (text !== null && text !== closedWith) await stored(id, decision, text);
    return "answered";
  }

  /** The user's answer in the card, stored through the Board's path, which wakes the manager; one that lost the race to a settle elsewhere is said not stored. */
  async function stored(id: CoordinatorId, decision: ChatQuestion, text: string): Promise<void> {
    // why "feed": the source means "its own card", wherever the card is shown (decision.ts).
    const answered = await answer(id, decision.id, text, { kind: "feed" });
    if (answered.kind !== "answered") await relay.notice(id, notStoredText(decision, store.decisions(id).find((each) => each.id === decision.id)?.outcome ?? null));
  }

  /** The card the manager's chat shows closes when its question was settled elsewhere, saying how; its answer then goes nowhere. */
  async function closeSettled(id: CoordinatorId): Promise<void> {
    const decisionId = showing.get(id);
    const chat = store.chat(id);
    if (decisionId === undefined || closing.has(decisionId) || chat === null) return;
    const decision = store.decisions(id).find((each) => each.id === decisionId);
    if (decision === undefined || decision.outcome === null) return;
    const words = settledWords(decision.outcome);
    closing.set(decisionId, words);
    const cards = (await bb.sdk.threads.interactions.list({ threadId: chat.threadId })).filter(({ status, payload }) => status === "pending" && isCardOf(payload, decision));
    for (const { id: interactionId } of cards) await bb.sdk.threads.interactions.resolve({ threadId: chat.threadId, interactionId, resolution: closingAnswer(words) });
  }

  /** Every open question on no issue of the manager, oldest first, shown again: `reshow`, as the desk recovers. */
  function presentAll(id: CoordinatorId, reshow: boolean): void {
    for (const decision of store.decisions(id).filter(isChatQuestion)) present(id, decision.id, reshow);
  }

  relay.onOpened((id) => presentAll(id, false));

  return {
    /** Shows a question the manager asked on no issue, or one whose row under Needs you was pressed, after any card its chat shows now. */
    present: (id: CoordinatorId, decisionId: DecisionId): void => present(id, decisionId),
    /** Every open question on no issue of each manager whose chat runs on the desk, oldest first: as the desk recovers after a restart or a reload. */
    presentOpen(deskId: string): void {
      for (const { id } of store.coordinators()) {
        if (store.chat(id)?.deskId === deskId) presentAll(id, true);
      }
    },
    /** Something of the manager's changed: a card whose question was settled elsewhere closes. */
    changed: (id: CoordinatorId): void => void closeSettled(id).catch(warn(`Could not close a card in ${id}'s chat whose question was settled`)),
  };
}

/** The RPC that shows a question's card again, as its row under Needs you is pressed. */
export function questionHandlers(questions: Pick<ChatQuestions, "present">): PluginRpcHandlers<Pick<typeof coordinatorContract, "showQuestion">> {
  return {
    showQuestion: ({ coordinatorId, decisionId }) => {
      questions.present(coordinatorId, decisionId);
      return {};
    },
  };
}

/** A question the chat shows: open, on no issue. */
type ChatQuestion = Decision & { outcome: null; issueId: null };
const isChatQuestion = (decision: Decision): decision is ChatQuestion => isOpen(decision) && decision.issueId === null;

/**
 * What a card closed by the plugin answers, as its row shows it: one line. why the answer cut: bb
 * refuses a card's free text past 4,096 characters, and the decision keeps it whole.
 */
function settledWords(outcome: Outcome): string {
  switch (outcome.kind) {
    case "answered":
      return `Answered elsewhere: ${clipped(outcome.text, 200)}`;
    case "withdrawn":
      return `Withdrawn by your manager: ${outcome.reason}`;
    default:
      return outcome satisfies never;
  }
}

/** Why the user's answer in a card wasn't stored: its question was settled first (null: it is gone). */
function notStoredText({ question }: Pick<Decision, "question">, outcome: Outcome | null): string {
  const why = outcome === null ? "it no longer exists" : outcome.kind === "answered" ? `it was answered already: ${outcome.text}` : `your manager withdrew it: ${outcome.reason}`;
  return `Your answer to "${question}" wasn't stored, as ${why}.`;
}
