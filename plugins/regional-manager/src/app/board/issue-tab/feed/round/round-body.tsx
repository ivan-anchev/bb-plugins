import { experimental_useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import { useId, type ReactNode } from "react";
import { coordinatorContract as contract, roundBodyKey } from "../../../../../contract.ts";
import type { HandoffBody } from "../../../../../model/agent/handoff.ts";
import type { DecisionId } from "../../../../../model/decision.ts";
import type { Round, RoundKey, Step as StepAt } from "../../../../../model/feed/round.ts";
import type { IssueId } from "../../../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../../../model/role.ts";
import { ownFindingsOf } from "../../../../../model/verdict/rounds/follow-up.ts";
import type { Outcome } from "../../../../../model/verdict/verdict.ts";
import { ReadFailure } from "../../../../ui/read-failure.tsx";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { useHoverCards } from "../../../issue/hover-card/use-hover-card.ts";
import { DiscloseGlyph } from "../../detail/disclose-glyph.tsx";
import { AgentName, MovedTo, When, type FeedAgents } from "../byline.tsx";
import { Attachments } from "./attachments.tsx";
import { FindingLines } from "./lines/finding-lines.tsx";
import { NoteLine } from "./lines/fold-line.tsx";
import { verdictLines } from "./lines/verdict-lines.tsx";

type Where = { coordinatorId: CoordinatorId; issueId: IssueId };

export function useRoundBody({ coordinatorId, issueId }: Where, round: RoundKey) {
  const key = roundBodyKey(coordinatorId, issueId, round);
  const read = experimental_useRpcKeyedQuery({ contract, method: "roundBodies", keys: [key] });
  return { body: read.data?.[key], error: read.error, retry: () => void read.refetchKeys([key]) };
}

type RoundBodyProps = Where & { round: Round; agents: FeedAgents };

export function RoundBody({ coordinatorId, issueId, round, agents }: RoundBodyProps) {
  const { body, error, retry } = useRoundBody({ coordinatorId, issueId }, round.key);
  const cards = useHoverCards();
  const loaded = body ?? null;
  const loading = body === undefined && error === null;
  const lines = loaded?.verdict == null ? null : verdictLines(loaded.verdict, round.by, cards);
  const verifierStrip = loaded?.verdict?.state === "returned" && <Attachments key="verifier-strip" coordinatorId={coordinatorId} attachments={loaded.verdict.attachments} whose="verifier" cards={cards} />;
  return (
    <div className="rmi-round-body" {...cards.board}>
      {error !== null && (
        <ReadFailure onRetry={retry}>
          Could not read round {round.number}: {error.message}
        </ReadFailure>
      )}
      {body === null && <p className="rmi-round-note">This round is no longer on record.</p>}
      <p className="rmi-round-said">{headlineOf(round)}</p>
      {loaded?.handoff != null && <Attachments coordinatorId={coordinatorId} attachments={loaded.handoff.attachments} whose="agent" cards={cards} />}
      {round.review.state === "missed" && <ReviewMissed why={loaded?.reviewMissed ?? null} />}
      {loaded !== null && <FindingLines findings={loaded.findings} own={ownFindingsOf(loaded)} cards={cards} />}
      {lines}
      {lines !== null && verifierStrip}
      {loading && (
        <p role="status" className="rmi-round-note">
          Loading round {round.number}…
        </p>
      )}
      <Outcome round={round} agents={agents} />
      {lines === null && verifierStrip}
      {loaded?.handoff != null && <Report handoff={loaded.handoff} />}
    </div>
  );
}

export function headlineOf({ by }: Round): string {
  switch (by.kind) {
    case "agent":
      return by.summary;
    case "final":
      return `Final check on ${by.defaultBranch}`;
    default:
      by satisfies never;
      return "";
  }
}

const ReviewMissed = ({ why }: { why: string | null }) => (
  <ul className="rmi-lines" aria-label="Review">
    <NoteLine tone={null} headline="Review missed" detail={why === null ? null : <p className="rmi-fold-claim">{why}</p>} />
  </ul>
);

function Outcome({ round, agents }: { round: Round; agents: FeedAgents }) {
  const { verdict, by } = round;
  if (verdict === null || verdict.criteria.length === 0 || round.inFlight) return null;
  return (
    <p className="rmi-outcome" data-result={verdict.outcome.kind}>
      <span>{by.kind === "agent" && verdict.fixRound !== null ? <SentBack agent={<AgentName agentId={by.agentId} agents={agents} />} asked={verdict.asked} {...verdict.fixRound} /> : outcomeText(verdict)}</span>
      {round.outcome !== null && <StepTime step={round.outcome} />}
    </p>
  );
}

function SentBack({ agent, round, delivery, asked }: { agent: ReactNode; asked: DecisionId | null } & NonNullable<NonNullable<Round["verdict"]>["fixRound"]>) {
  switch (delivery) {
    case "sent":
      return (
        <>
          Sent back to {agent} as fix round {round}
        </>
      );
    case "maybe":
      return (
        <>
          Maybe sent back to {agent} as fix round {round}: {asked === null ? "the regional manager decides" : `at its cap, the plugin asked you (${asked})`}
        </>
      );
    default:
      delivery satisfies never;
      return null;
  }
}

function outcomeText({ outcome, criteria, asked }: NonNullable<Round["verdict"]>): string {
  if (asked !== null) return `Not sent back: at its cap, the plugin asked you (${asked})`;
  return outcome.kind === "superseded" && criteria.length > 0 ? "Replaced before CI was judged" : OUTCOME[outcome.kind];
}

const OUTCOME: Record<Outcome, string> = {
  pass: "Passed",
  fail: "Not sent back: the regional manager decides",
  "could-not-run": "No verdict: the regional manager decides",
  superseded: "Replaced before its verdict",
  unverified: "Not verified: verification was off",
  pending: "Waiting for its verdict",
  "waiting-for-ci": "Waiting for CI",
};

const StepTime = ({ step }: { step: StepAt }) => (
  <>
    <MovedTo status={step.moved} /> <When at={step.at} />
  </>
);

function Report({ handoff }: { handoff: HandoffBody }) {
  const parts = [
    { title: "Did", items: handoff.did },
    { title: "Evidence", items: handoff.evidence, code: true },
    { title: "Concerns", items: handoff.concerns },
    { title: "Deviations", items: handoff.deviations },
    { title: "Findings", items: handoff.findings },
  ].filter(({ items }) => items.length > 0);
  if (parts.length === 0 && handoff.report === null) return null;
  return (
    <details className="rmi-report-fold">
      <summary>
        <DiscloseGlyph />
        Report
      </summary>
      <div className="rmi-report-parts">
        {handoff.report !== null && <ResearchReport {...handoff.report} />}
        {parts.map(({ title, items, code }) => (
          <section key={title} className="rmi-reported">
            <h4>{title}</h4>
            <ul data-code={code || undefined}>
              {items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </details>
  );
}

function ResearchReport({ report, file }: NonNullable<HandoffBody["report"]>) {
  const headId = useId();
  return (
    <section className="rmi-reported">
      <h4 id={headId} className="rmi-report-head">
        Report <span className="rmi-report-file">{file}</span>
      </h4>
      <div tabIndex={0} role="region" aria-labelledby={headId} className="rmi-report">
        <TabMarkdown text={report} />
      </div>
    </section>
  );
}
