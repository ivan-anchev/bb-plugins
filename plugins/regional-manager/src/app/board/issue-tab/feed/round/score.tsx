import { createContext, useContext } from "react";
import type { DecisionId } from "../../../../../model/decision.ts";
import { scoreOf, type Round } from "../../../../../model/feed/round.ts";
import { ordinal } from "../../../../../model/verdict/rounds/cap.ts";
import { NOT_CLEAN, NOT_CLEAN_TREE } from "../../../../../model/verdict/checkout.ts";
import { ResultGlyph } from "./result-glyph.tsx";

export function Score({ round, open }: { round: Round; open: boolean }) {
  const score = scoreOf(round);
  if (score === null) return <HandoffEnd round={round} />;
  switch (score.kind) {
    case "judged":
      return (
        <span className="rmi-score" data-result="pass">
          {open ? (
            "Passed"
          ) : (
            <>
              <ResultGlyph result="pass" />
              <span className="sr-only">Passed: </span>
              {score.passed} of {score.of}
            </>
          )}
        </span>
      );
    case "failed":
      return (
        <span className="rmi-score" data-result="fail">
          {!open && <ResultGlyph result="fail" />}
          {score.by !== "criteria" ? (
            <span className="rmi-score-text" title={failedByText(score.by, round.by)}>
              {failedByText(score.by, round.by)}
            </span>
          ) : open ? (
            "Criteria failed"
          ) : (
            <>
              <span className="sr-only">Failed: </span>
              {score.passed} of {score.of}
            </>
          )}
        </span>
      );
    case "pending":
      return <span className="rmi-score">{PENDING[score.stage]}</span>;
    case "unjudged":
      return (
        <span className="rmi-score" data-tone={score.outcome === "could-not-run" ? "warning" : undefined}>
          {UNJUDGED[score.outcome]}
        </span>
      );
    default:
      score satisfies never;
      return null;
  }
}

export const CapCounts = createContext<ReadonlyMap<DecisionId, number>>(new Map());

export function AskedNote({ asked }: { asked: DecisionId | null }) {
  const counts = useContext(CapCounts);
  if (asked === null) return null;
  const failed = counts.get(asked);
  const text = failed === undefined ? "Failed verification: asked you" : `${ordinal(failed)} failed verification: asked you`;
  return (
    <span className="rmi-score-asked" title={`${text} on the board (${asked})`}>
      <span aria-hidden="true">· </span>
      {text}
    </span>
  );
}

function HandoffEnd({ round: { by } }: { round: Round }) {
  switch (by.kind) {
    case "final":
      return null;
    case "agent":
      return <HandoffStatus status={by.status} />;
    default:
      by satisfies never;
      return null;
  }
}

function HandoffStatus({ status }: { status: Extract<Round["by"], { kind: "agent" }>["status"] }) {
  switch (status) {
    case "done":
      return null;
    case "blocked":
      return (
        <span className="rmi-score" data-tone="warning">
          Blocked
        </span>
      );
    case "gave-up":
      return (
        <span className="rmi-score" data-tone="failed">
          Gave up
        </span>
      );
    default:
      status satisfies never;
      return null;
  }
}

function failedByText(by: "checkout" | "must-fix" | "defect" | "ci", round: Round["by"]): string {
  switch (by) {
    case "ci":
      return "CI failed";
    case "must-fix":
      return "Must-fix upheld";
    case "defect":
      return "Blocking defect found";
    case "checkout":
      return round.kind === "final" ? NOT_CLEAN_TREE : NOT_CLEAN;
    default:
      return by satisfies never;
  }
}

const PENDING = { reviewing: "Reviewing…", verifying: "Verifying…", ci: "Waiting for CI…" } as const;

const UNJUDGED = { "could-not-run": "Couldn't verify", superseded: "Replaced", unverified: "Not verified" } as const;
