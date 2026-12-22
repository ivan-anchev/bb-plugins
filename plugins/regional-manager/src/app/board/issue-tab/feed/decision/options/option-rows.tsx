import "./options.css";
import { useState } from "react";
import type { AskedDecision } from "../../../../../../model/decision.ts";
import type { CoordinatorId } from "../../../../../../model/role.ts";
import { handFocusToCard, OptionItem, type Chosen } from "./option-item.tsx";
import { OwnWordsRow } from "./own-words-row.tsx";

type Answering = { sent: string | null; send(text: string): boolean };

type OptionRowsProps = {
  coordinatorId: CoordinatorId;
  decision: AskedDecision;
  answering: Answering | null;
  chosen: Chosen | null;
  landed: boolean;
};

export function OptionRows({ coordinatorId, decision, answering, chosen, landed }: OptionRowsProps) {
  const { options, recommended } = decision;
  const [shown, setShown] = useState<number | null>(null);
  const [reopened, setReopened] = useState<number | null>(null);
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
            open={shown === index}
            toggle={() => setShown(shown === index ? null : index)}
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
