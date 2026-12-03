// What a square in Done when says, as its name and in its popover: a round's verdict on one
// criterion (the result, the round, the verifier's one line, the earlier words it judged, and its
// evidence when short, read with the round's body), or a round's verdict on its criteria in sum.
import type { Column, Mark } from "../../../../../model/feed/done-when.ts";
import type { IssueId } from "../../../../../model/issue/issue.ts";
import type { CoordinatorId } from "../../../../../model/role.ts";
import { ReadFailure } from "../../../../ui/read-failure.tsx";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { RESULT_WORD } from "../round/result-glyph.tsx";
import { useRoundBody } from "../round/round-body.tsx";
import { SquareGlyph, type Look } from "./square.tsx";

/** What a square says: its button's name, how it draws, and its popover's title. */
type Said = { name: string; look: Look; title: string };

/** What a round's mark on criterion `n` says. */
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
    default:
      return mark satisfies never;
  }
}

/** What a round's own square in the head says: its verdict on its criteria in sum. */
export function roundSays({ number, sum }: Column): Said {
  if (sum.kind === "verifying") return VERIFYING(number);
  const word = RESULT_WORD[sum.result];
  return { name: `Round ${number}: ${word}, ${passedOf(sum)}`, look: { mark: sum.result, earlier: false }, title: titleOf(word) };
}

export type Where = { coordinatorId: CoordinatorId; issueId: IssueId };

/** A round's verdict on one criterion, in its square's popover. */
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
    </>
  );
}

/** A round's verdict on its criteria in sum, in its head square's popover. */
export function RoundPopover({ column }: { column: Column }) {
  const { sum } = column;
  return (
    <>
      <PopoverHead said={roundSays(column)} round={column.number} />
      <p className="rmi-dw-pop-why">{sum.kind === "verifying" ? STILL_TO_COME : `${titleOf(passedOf(sum))}.`}</p>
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

/** The evidence the round's verifier gave for the criterion at `at` of its check, when it is short enough for the popover; the round's body has it. */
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

/** Evidence short enough for a popover: four lines or fewer, of the popover's width. */
const isShort = (evidence: string): boolean => evidence.split("\n").length <= 4 && evidence.length <= 220;

const VERIFYING = (round: number): Said => ({ name: `Round ${round}: being verified`, look: { mark: "verifying", earlier: false }, title: "Verifying" });

const STILL_TO_COME = "Its verdict is still to come.";

const passedOf = ({ passed, of }: { passed: number; of: number }) => `${passed} of ${of} criteria passed`;

const titleOf = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
