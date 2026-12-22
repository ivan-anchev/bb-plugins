import type { Column, Mark } from "../../../../../model/feed/done-when.ts";
import type { IssueId } from "../../../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../../../model/role.ts";
import { ReadFailure } from "../../../../ui/read-failure.tsx";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { RESULT_WORD } from "../round/result-glyph.tsx";
import { useRoundBody } from "../round/round-body.tsx";
import { SquareGlyph, type Look } from "./square.tsx";

type Said = { name: string; look: Look; title: string };

export function markSays(mark: Mark, round: number): Said {
  switch (mark.kind) {
    case "judged": {
      const { result } = mark.judged;
      const earlier = mark.words === "earlier";
      return { name: `Round ${round}: ${RESULT_WORD[result]}${earlier ? ", on its earlier words" : ""}`, look: { mark: result, earlier }, title: titleOf(RESULT_WORD[result]) };
    }
    case "unjudged":
      return { name: `Round ${round}: not checked against these words`, look: { mark: "none", earlier: false }, title: "Not checked" };
    case "verifying":
      return VERIFYING(round);
    case "no-verdict":
      return { name: `Round ${round}: no verdict`, look: { mark: "none", earlier: false }, title: "No verdict" };
    default:
      return mark satisfies never;
  }
}

export function roundSays({ number, sum }: Column): Said {
  switch (sum.kind) {
    case "verifying":
      return VERIFYING(number);
    case "no-verdict":
      return { name: `Round ${number}: ${RESULT_WORD.unverifiable}, no verdict`, look: { mark: "unverifiable", earlier: false }, title: titleOf(RESULT_WORD.unverifiable) };
    case "judged": {
      const word = RESULT_WORD[sum.result];
      return { name: `Round ${number}: ${word}, ${passedOf(sum)}`, look: { mark: sum.result, earlier: false }, title: titleOf(word) };
    }
    default:
      return sum satisfies never;
  }
}

export type Where = { coordinatorId: CoordinatorId; issueId: IssueId };

export function MarkPopover({ where, column, mark }: { where: Where; column: Column; mark: Mark }) {
  const said = markSays(mark, column.number);
  return (
    <>
      <PopoverHead said={said} round={column.number} />
      {mark.kind === "judged" && (
        <>
          <div className="rmi-dw-pop-why">
            <TabMarkdown text={mark.judged.shows} />
          </div>
          {mark.words === "earlier" && (
            <div className="rmi-dw-pop-was">
              <span>Judged the earlier words:</span>
              <TabMarkdown text={mark.judged.criterion} />
            </div>
          )}
          <ShortEvidence where={where} column={column} at={mark.at} />
        </>
      )}
      {mark.kind === "unjudged" && <p className="rmi-dw-pop-why">Round {column.number} judged no criterion with these words.</p>}
      {mark.kind === "verifying" && <p className="rmi-dw-pop-why">{STILL_TO_COME}</p>}
      {mark.kind === "no-verdict" && <p className="rmi-dw-pop-why">{noVerdictText(mark.outcome)}</p>}
    </>
  );
}

export function RoundPopover({ column }: { column: Column }) {
  const { sum } = column;
  return (
    <>
      <PopoverHead said={roundSays(column)} round={column.number} />
      <p className="rmi-dw-pop-why">{sumText(sum)}</p>
    </>
  );
}

function PopoverHead({ said, round }: { said: Said; round: number }) {
  return (
    <div className="rmi-dw-pop-head">
      <SquareGlyph look={said.look} />
      <b>{said.title}</b>
      <span className="rmi-dw-pop-round">Round {round}</span>
    </div>
  );
}

function ShortEvidence({ where, column, at }: { where: Where; column: Column; at: number }) {
  const { body, error, retry } = useRoundBody(where, column.key);
  if (error !== null) {
    return (
      <ReadFailure onRetry={retry}>
        Could not read round {column.number}'s evidence: {error.message}
      </ReadFailure>
    );
  }
  const verdict = body?.verdict ?? null;
  const evidence = verdict?.state === "returned" ? (verdict.criteria[at]?.evidence ?? null) : null;
  return evidence !== null && isShort(evidence) ? <pre className="rmi-evidence rmi-dw-pop-evidence">{evidence}</pre> : null;
}

const isShort = (evidence: string): boolean => evidence.split("\n").length <= 4 && evidence.length <= 220;

function sumText(sum: Column["sum"]): string {
  switch (sum.kind) {
    case "verifying":
      return STILL_TO_COME;
    case "no-verdict":
      return noVerdictText(sum.outcome);
    case "judged":
      return `${titleOf(passedOf(sum))}.`;
    default:
      return sum satisfies never;
  }
}

function noVerdictText(outcome: Extract<Column["sum"], { kind: "no-verdict" }>["outcome"]): string {
  switch (outcome) {
    case "could-not-run":
      return "Its check couldn't run, so no verdict came.";
    case "superseded":
      return "A newer handoff replaced it before its verdict.";
    case "unverified":
      return "Verification was off, so nothing checked it.";
    case "pass":
    case "fail":
    case "pending":
    case "waiting-for-ci":
      return "Its verdict judged no criterion.";
    default:
      outcome satisfies never;
      return "Its verdict judged no criterion.";
  }
}

const VERIFYING = (round: number): Said => ({ name: `Round ${round}: being verified`, look: { mark: "verifying", earlier: false }, title: "Verifying" });

const STILL_TO_COME = "Its verdict is still to come.";

const passedOf = ({ passed, of }: { passed: number; of: number }) => `${passed} of ${of} criteria passed`;

const titleOf = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
