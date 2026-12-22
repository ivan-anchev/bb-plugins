import { useEffect, type KeyboardEvent } from "react";
import { z } from "zod";
import { MAX_ANSWER_CHARS, type Decision, type DecisionId } from "../../model/decision.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { useHoldEscape } from "../ui/hold-escape.ts";
import { useStored, writeStored } from "../ui/stored.ts";

export function useAnswerDraft(coordinatorId: CoordinatorId, decisionId: DecisionId, send: (text: string) => void) {
  const typed = useStored(localStorage, answerDraftKeyOf(coordinatorId, decisionId), answerDraftSchema);
  const draft = typed.value ?? "";
  useHoldEscape(draft.trim() !== "");
  return {
    draft,
    type: (text: string) => typed.store(text === "" ? null : text),
    onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
      if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
      event.preventDefault();
      send(draft);
    },
  };
}

const answerDraftKeyOf = (coordinatorId: CoordinatorId, decisionId: DecisionId): string => `coordinator-decision-answer:${coordinatorId}:${decisionId}`;

export const answerDraftSchema = z.string().min(1).max(MAX_ANSWER_CHARS);

export function useAnsweredDraftsDropped(coordinatorId: CoordinatorId, decisions: readonly Pick<Decision, "id" | "outcome">[]): void {
  useEffect(
    function dropAnsweredDrafts() {
      for (const { id, outcome } of decisions) if (outcome !== null) writeStored(localStorage, answerDraftKeyOf(coordinatorId, id), null);
    },
    [coordinatorId, decisions],
  );
}
