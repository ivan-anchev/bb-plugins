import { experimental_useRpcMutation } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { coordinatorContract as contract } from "../../contract.ts";
import type { DecisionId } from "../../model/decision.ts";
import type { CoordinatorId } from "../../model/role.ts";

export function useAnswer(coordinatorId: CoordinatorId, decisionId: DecisionId) {
  const save = experimental_useRpcMutation({ contract, method: "answerDecision" });
  const [sent, setSent] = useState<string | null>(null);

  function send(text: string): boolean {
    if (sent !== null || text.trim() === "") return false;
    setSent(text);
    save.mutate({ coordinatorId, decisionId, answer: text }).catch(() => setSent(null));
    return true;
  }

  return { sent, send, error: sent === null ? save.error : null };
}
