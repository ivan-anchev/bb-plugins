import { MAX_ANSWER_CHARS, type DecisionId } from "../../../../../../model/decision.ts";
import type { CoordinatorId } from "../../../../../../model/role.ts";
import { Button } from "../../../../../ui/button.tsx";
import { GrowingTextarea } from "../../../../../ui/growing-textarea.tsx";
import { useAnswerDraft } from "../../../../answer-draft.ts";
import { NumberKey, Sending } from "./option-item.tsx";

type OwnWordsRowProps = { coordinatorId: CoordinatorId; decisionId: DecisionId; number: number; alone: boolean; busy: boolean; sending: boolean; send(text: string): void };

export function OwnWordsRow({ coordinatorId, decisionId, number, alone, busy, sending, send }: OwnWordsRowProps) {
  const { draft, type, onKeyDown } = useAnswerDraft(coordinatorId, decisionId, send);
  return (
    <form
      className="rmi-q-row rmi-q-own"
      data-sending={sending || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        send(draft);
      }}
    >
      <NumberKey number={number} sending={sending} />
      <GrowingTextarea
        value={draft}
        onChange={(event) => type(event.target.value)}
        onKeyDown={onKeyDown}
        readOnly={busy}
        maxLength={MAX_ANSWER_CHARS}
        aria-keyshortcuts={String(number)}
        aria-label={alone ? "Your answer" : "Your answer, in your own words"}
        placeholder={alone ? "Type your answer" : "Something else…"}
      />
      {sending && <Sending />}
      {draft.trim() !== "" && (
        <Button type="submit" variant="default" size="xs" aria-disabled={busy}>
          Send
        </Button>
      )}
    </form>
  );
}
