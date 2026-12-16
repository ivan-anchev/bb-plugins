// A question's options in its card, one list from asked to settled, so an answer settles in place.
// While the question takes an answer: a numbered row per option, the one the regional manager
// recommended tagged so, then a last numbered row for the user's own words. A press on an option
// with details, or its number, selects it and opens them under it, with Answer at their foot; a press
// on one without details answers with it at once. While an answer sends, its row says so and the
// others recede. Settled, the rows stay, the chosen one marked ✓, and an option with details opens
// them again from its chevron. None is ever disabled, so focus stays put, and what leaves as the
// question settles hands the card the focus it held (option-item.tsx).
import "./options.css";
import { useState } from "react";
import type { AskedDecision } from "../../../../../../model/decision.ts";
import type { CoordinatorId } from "../../../../../../model/role.ts";
import { handFocusToCard, OptionItem, type Chosen } from "./option-item.tsx";
import { OwnWordsRow } from "./own-words-row.tsx";

/** How the card answers while the question takes one: the answer on its way (null: none), and the send (use-answer.ts). */
type Answering = { sent: string | null; send(text: string): boolean };

type OptionRowsProps = {
  coordinatorId: CoordinatorId;
  decision: AskedDecision;
  /** null once the question takes no answer. */
  answering: Answering | null;
  /** The option an answer in the card chose (null: none). */
  chosen: Chosen | null;
  /** The answer this card sent has landed: the ✓ draws in (options.css), which a card read already answered never plays. */
  landed: boolean;
};

export function OptionRows({ coordinatorId, decision, answering, chosen, landed }: OptionRowsProps) {
  const { options, recommended } = decision;
  // The option open while asking, and the one opened again once settled, by index. why two: the one
  // selected to answer with closes as the answer lands, and the settled rows start with none open.
  const [selected, setSelected] = useState<number | null>(null);
  const [reopened, setReopened] = useState<number | null>(null);
  // The row whose answer is on its way, by its number. why kept, not matched by the answer's words:
  // words typed in the last row may be an option's too, and the row that sent them says so.
  const [pressed, setPressed] = useState<number | null>(null);
  if (answering === null && options.length === 0) return null;
  const busy = answering !== null && answering.sent !== null;
  const sendFrom = (number: number) => (text: string) => {
    if (answering?.send(text)) setPressed(number);
  };
  const own = options.length + 1;
  return (
    <ul aria-label="Options" className="rmi-q-rows" data-busy={busy || undefined} data-settled={answering === null || undefined} data-landed={landed || undefined}>
      {options.map((option, index) => {
        const number = index + 1;
        return answering === null ? (
          <OptionItem key={option.label} option={option} open={reopened === index} toggle={() => setReopened(reopened === index ? null : index)} asked={{ kind: "settled", chosen: chosen?.index === index ? chosen : null }} />
        ) : (
          <OptionItem
            key={option.label}
            option={option}
            open={selected === index}
            toggle={() => {
              // why: while an answer sends, the choice is made, so no other option opens.
              if (!busy) setSelected(selected === index ? null : index);
            }}
            asked={{ kind: "asking", number, recommended: option.label === recommended, busy, sending: busy && pressed === number, answer: () => sendFrom(number)(option.label) }}
          />
        );
      })}
      {answering !== null && (
        <li ref={handFocusToCard} className="rmi-q-item">
          <OwnWordsRow coordinatorId={coordinatorId} decisionId={decision.id} number={own} alone={options.length === 0} busy={busy} sending={busy && pressed === own} send={sendFrom(own)} />
        </li>
      )}
    </ul>
  );
}
