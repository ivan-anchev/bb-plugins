import "./feed.css";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { IssueFeed, IssueRow } from "../../../../contract.ts";
import type { CardEntry, Entry, Filter } from "../../../../model/feed/entry.ts";
import type { Round, RoundKey } from "../../../../model/feed/round.ts";
import { isVerified } from "../../../../model/issue/kind.ts";
import { isClosed } from "../../../../model/issue/relations.ts";
import type { IssueStatus } from "../../../../model/issue/status.ts";
import type { CoordinatorId } from "../../../../model/role.ts";
import type { FeedAgents } from "./byline.tsx";
import type { CommentId } from "../../../../model/feed/comment-id.ts";
import type { Comment } from "../../../../model/feed/comment.ts";
import type { DecisionId } from "../../../../model/decision.ts";
import { questionWaitedOn } from "../../../../model/verdict/rounds/cap.ts";
import { useQuestionReveal } from "../question-reveal.ts";
import { CommentCard } from "./comment-card.tsx";
import { CommentComposer } from "./comment-composer.tsx";
import { DecisionCard } from "./decision/decision-card.tsx";
import { DoneWhen } from "./done-when/done-when.tsx";
import { EntryLine } from "./line/entry-line.tsx";
import { RunFold, useOpenRuns } from "./line/run-fold.tsx";
import { activityOf, type Item, type Run } from "./line/runs.ts";
import { RoundCard } from "./round/round-card.tsx";
import { CapCounts } from "./round/score.tsx";

const FILTERS: readonly { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "rounds", label: "Rounds" },
  { value: "discussion", label: "Discussion" },
];

type FeedProps = { coordinatorId: CoordinatorId; issue: IssueRow; feed: IssueFeed };

export function Feed({ coordinatorId, issue, feed }: FeedProps) {
  const titleId = useId();
  const [filter, setFilter] = useState<Filter>("all");
  const [chosen, setChosen] = useState<ReadonlyMap<RoundKey, boolean>>(new Map());
  const rounds = roundsIn(feed.entries);
  const latest = rounds.at(-1)?.key ?? null;
  const isOpen = (round: Round): boolean => chosen.get(round.key) ?? round.key === latest;
  const toggle = (round: Round) => setChosen((now) => new Map(now).set(round.key, !isOpen(round)));
  const engage = (round: Round) => setChosen((now) => (now.has(round.key) ? now : new Map(now).set(round.key, true)));
  const runs = useOpenRuns();
  const { asked, taken } = useQuestionReveal(coordinatorId, issue.id);
  const revealing = asked ? waitedOn(feed.entries, issue.status) : null;
  if (revealing !== null && filter === "rounds") setFilter("all");
  useEffect(
    function takeRevealOfNone() {
      if (asked && revealing === null) taken();
    },
    [asked, taken, revealing],
  );
  const shown = activityOf(feed.entries, filter);
  const comments = commentsIn(feed.entries);
  return (
    <CapCounts.Provider value={capCountsIn(feed.entries)}>
      {feed.doneCriteria.length > 0 && <DoneWhen coordinatorId={coordinatorId} issueId={issue.id} verified={isVerified(issue.kind)} criteria={feed.doneCriteria} entries={feed.entries} />}
      <section className="rmi-part" aria-labelledby={titleId}>
        <div className="rmi-section-head">
          <h3 id={titleId} className="rmi-part-title">
            Activity
          </h3>
          <div role="group" aria-label="Show" className="rmi-filter">
            {FILTERS.map(({ value, label }) => (
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {shown.length === 0 ? (
          <p className="rmi-verdict-meta">{filter === "discussion" ? "No comments, decisions or questions yet." : "No rounds yet."}</p>
        ) : (
          <ol className="rmi-entries">
            {shown.map((item) => (
              <li key={item.key}>
                <ItemView item={item} agents={feed.agents} isRunOpen={runs.isOpen} onRunToggle={runs.toggle}>
                  {(entry) => <CardView coordinatorId={coordinatorId} issue={issue} agents={feed.agents} comments={comments} entry={entry} revealing={revealing} onRevealed={taken} isOpen={isOpen} onToggle={toggle} onEngage={engage} />}
                </ItemView>
              </li>
            ))}
          </ol>
        )}
        <CommentComposer coordinatorId={coordinatorId} issueId={issue.id} posted={comments} />
      </section>
    </CapCounts.Provider>
  );
}

type ItemViewProps = { item: Item; agents: FeedAgents; isRunOpen(run: Run): boolean; onRunToggle(run: Run): void; children(card: CardEntry): ReactNode };

function ItemView({ item, agents, isRunOpen, onRunToggle, children }: ItemViewProps) {
  switch (item.kind) {
    case "card":
      return children(item.entry);
    case "row":
      return <EntryLine entry={item.entry} agents={agents} />;
    case "run":
      return <RunFold run={item} agents={agents} open={isRunOpen(item)} onToggle={() => onRunToggle(item)} />;
    default:
      item satisfies never;
      return null;
  }
}

type CardViewProps = {
  coordinatorId: CoordinatorId;
  issue: IssueRow;
  agents: FeedAgents;
  comments: ReadonlyMap<CommentId, Comment>;
  entry: CardEntry;
  revealing: DecisionId | null;
  onRevealed(): void;
  isOpen(round: Round): boolean;
  onToggle(round: Round): void;
  onEngage(round: Round): void;
};

function CardView({ coordinatorId, issue, agents, comments, entry, revealing, onRevealed, isOpen, onToggle, onEngage }: CardViewProps) {
  switch (entry.kind) {
    case "round":
      return <RoundCard coordinatorId={coordinatorId} issueId={issue.id} round={entry.round} agents={agents} open={isOpen(entry.round)} onToggle={() => onToggle(entry.round)} onEngage={() => onEngage(entry.round)} />;
    case "decision":
      return <DecisionCard coordinatorId={coordinatorId} agents={agents} decision={entry.decision} status={issue.status} onRevealed={entry.decision.kind === "asked" && entry.decision.id === revealing ? onRevealed : null} />;
    case "comment": {
      const { replyTo } = entry.comment;
      return <CommentCard coordinatorId={coordinatorId} entry={entry} answered={replyTo === null ? null : (comments.get(replyTo) ?? null)} agents={agents} />;
    }
    default:
      entry satisfies never;
      return null;
  }
}

const commentsIn = (entries: readonly Entry[]): Map<CommentId, Comment> => new Map(entries.flatMap((entry) => (entry.kind === "comment" ? [[entry.comment.id, entry.comment] as const] : [])));

const capCountsIn = (entries: readonly Entry[]): ReadonlyMap<DecisionId, number> =>
  new Map(entries.flatMap((entry) => (entry.kind === "decision" && entry.decision.kind === "asked" && entry.decision.cap !== null ? [[entry.decision.id, entry.decision.cap] as const] : [])));

const waitedOn = (entries: readonly Entry[], status: IssueStatus): DecisionId | null =>
  questionWaitedOn(
    entries.flatMap((entry) => (entry.kind === "decision" && entry.decision.kind === "asked" ? [entry.decision] : [])),
    isClosed(status),
  )?.id ?? null;

const roundsIn = (entries: readonly Entry[]): Round[] => entries.flatMap((entry) => (entry.kind === "round" ? [entry.round] : []));
