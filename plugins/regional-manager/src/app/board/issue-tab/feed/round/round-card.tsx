import { useId } from "react";
import type { Round } from "../../../../../model/feed/round.ts";
import type { IssueId } from "../../../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../../../model/role.ts";
import { DiscloseGlyph } from "../../detail/disclose-glyph.tsx";
import { When, type FeedAgents } from "../byline.tsx";
import { headlineOf, RoundBody } from "./round-body.tsx";
import { AskedNote, Score } from "./score.tsx";

type RoundCardProps = { coordinatorId: CoordinatorId; issueId: IssueId; round: Round; agents: FeedAgents; open: boolean; onToggle(): void; onEngage(): void };

export function RoundCard({ coordinatorId, issueId, round, agents, open, onToggle, onEngage }: RoundCardProps) {
  const bodyId = useId();
  return (
    <article className="rmi-round" data-open={open || undefined} aria-label={`Round ${round.number}`}>
      <button type="button" className="rmi-round-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <DiscloseGlyph />
        <span className="rmi-round-name">Round {round.number}</span>
        <span className="rmi-round-summary" title={headlineOf(round)}>
          {headlineOf(round)}
        </span>
        <FoundCount review={round.review} />
        <Score round={round} open={open} />
        <AskedNote asked={round.verdict?.asked ?? null} />
        <When at={round.handed.at} />
      </button>
      <div id={bodyId} hidden={!open} onFocusCapture={onEngage} onPointerDownCapture={onEngage}>
        {open && <RoundBody coordinatorId={coordinatorId} issueId={issueId} round={round} agents={agents} />}
      </div>
    </article>
  );
}

function FoundCount({ review }: { review: Round["review"] }) {
  if (review.state !== "reported") return null;
  return <span className="rmi-round-found">{findingsText(review)}</span>;
}

function findingsText({ findings, held, downgraded }: Extract<Round["review"], { state: "reported" }>): string {
  const found = findings === 0 ? "No findings" : `${findings} ${findings === 1 ? "finding" : "findings"}`;
  if (held === null || findings === 0) return found;
  return downgraded === null || downgraded === 0 ? `${found}, ${held} held` : `${found}, ${held} held (${downgraded} downgraded)`;
}
