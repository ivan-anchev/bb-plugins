import "./decision.css";
import { useEffect, useRef, type AnimationEvent } from "react";
import type { AskedDecision, IssueDecision } from "../../../../../model/decision.ts";
import { isClosed } from "../../../../../model/issue/relations.ts";
import type { IssueStatus } from "../../../../../model/issue/status.ts";
import { stillWaits } from "../../../../../model/verdict/rounds/cap.ts";
import type { CoordinatorId } from "../../../../../model/role.ts";
import { AVATAR_HOST } from "../../../../profile/avatar/avatar-host.ts";
import { firstSentence } from "../../../../ui/tab-markdown/first-sentence.ts";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { centerInTabPage } from "../../../../ui/tab-page.tsx";
import { useAnswer } from "../../../use-answer.ts";
import { AgentName, ManagerName, When, type FeedAgents } from "../byline.tsx";
import { Clamp } from "../clamp.tsx";
import { pressQuestionKey } from "./options/answer-keys.ts";
import { OptionRows } from "./options/option-rows.tsx";
import { QuestionContext } from "./question-context.tsx";
import { chosenOf, SettledNote } from "./settled.tsx";

type DecisionCardProps = { coordinatorId: CoordinatorId; agents: FeedAgents; decision: IssueDecision; status: IssueStatus; onRevealed: (() => void) | null };

export function DecisionCard({ coordinatorId, agents, decision, status, onRevealed }: DecisionCardProps) {
  switch (decision.kind) {
    case "asked":
      return <Question coordinatorId={coordinatorId} agents={agents} decision={decision} status={status} onRevealed={onRevealed} />;
    case "recorded":
      return (
        <article className="rmi-decision" aria-label="Decision">
          <p {...AVATAR_HOST} className="rmi-decision-head">
            <ManagerName coordinatorId={coordinatorId} /> decided <When at={decision.at} />
          </p>
          <Clamp lines={3} whole={firstSentence} className="rmi-decision-text">
            <TabMarkdown text={decision.text} />
          </Clamp>
        </article>
      );
    default:
      decision satisfies never;
      return null;
  }
}

function Question({ coordinatorId, agents, decision, status, onRevealed }: Omit<DecisionCardProps, "decision"> & { decision: AskedDecision }) {
  const { sent, send, error } = useAnswer(coordinatorId, decision.id);
  const open = decision.outcome === null && stillWaits(decision, isClosed(status));
  const card = useRevealed(onRevealed);
  return (
    <article ref={card} tabIndex={-1} className="rmi-decision" aria-label={`Question ${decision.id}`} onKeyDown={pressQuestionKey} onAnimationEnd={ringGone}>
      <p {...AVATAR_HOST} className="rmi-decision-head">
        <Asker coordinatorId={coordinatorId} agents={agents} decision={decision} /> asked you <When at={decision.at} />
      </p>
      <p className="rmi-decision-text">{decision.question}</p>
      {decision.context !== null && <QuestionContext text={decision.context} />}
      <OptionRows coordinatorId={coordinatorId} decision={decision} answering={open ? { sent, send } : null} chosen={chosenOf(decision)} landed={sent !== null && decision.outcome !== null} />
      {!open && <SettledNote decision={decision} status={status} />}
      {error !== null && (
        <p role="alert" className="rmi-decision-error">
          Could not send your answer: {error.message}
        </p>
      )}
    </article>
  );
}

function Asker({ coordinatorId, agents, decision }: { coordinatorId: CoordinatorId; agents: FeedAgents; decision: AskedDecision }) {
  if (decision.askedBy !== null) return <AgentName agentId={decision.askedBy} agents={agents} />;
  return decision.cap === null ? <ManagerName coordinatorId={coordinatorId} /> : <span className="rmi-actor">The plugin</span>;
}

function useRevealed(onRevealed: (() => void) | null) {
  const card = useRef<HTMLElement>(null);
  useEffect(
    function reveal() {
      const shown = card.current;
      if (onRevealed === null || shown === null) return;
      centerInTabPage(shown);
      shown.dataset.revealed = "";
      (shown.querySelector<HTMLElement>("[aria-keyshortcuts]") ?? shown).focus(FOCUS_SHOWN);
      onRevealed();
    },
    [onRevealed],
  );
  return card;
}

const FOCUS_SHOWN: FocusOptions & { focusVisible: boolean } = { preventScroll: true, focusVisible: true };

function ringGone(event: AnimationEvent<HTMLElement>) {
  if (event.target === event.currentTarget) delete event.currentTarget.dataset.revealed;
}
