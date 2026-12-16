// A question that takes no answer any more, under its rows (options/option-rows.tsx): answered in its
// card, the option chosen is marked on its row, or the user's own words, which no option matches,
// show once, as Markdown, under the rows; answered elsewhere, in the manager's thread or a comment,
// which the manager recorded, no row is marked and the words show under them with where they were
// given; withdrawn by the manager, its reason; lapsed, why none takes an answer. Only a press in the
// card marks a row, so a choice reads as the row the user pressed.
import type { ReactNode } from "react";
import { sourceText, type AskedDecision } from "../../../../../model/decision.ts";
import { STATUS_LABELS, type IssueStatus } from "../../../../../model/issue/status.ts";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { When } from "../byline.tsx";
import type { Chosen } from "./options/option-item.tsx";

/** The option an answer given in the card chose, by its place among the options; null: none, as for words of the user's own or an answer given elsewhere. */
export function chosenOf({ options, outcome }: AskedDecision): Chosen | null {
  if (outcome?.kind !== "answered" || outcome.source.kind !== "feed") return null;
  // why one match, by index: it marks the option and hides the words, so neither can disagree with the other.
  const index = options.findIndex(({ label }) => label === outcome.text);
  return index === -1 ? null : { index, at: outcome.at };
}

/** What shows under a settled or lapsed question's rows: the answer's words when no row marks them, the withdrawal's reason, or why it lapsed. */
export function SettledNote({ decision, status }: { decision: AskedDecision; status: IssueStatus }) {
  const { outcome } = decision;
  if (outcome === null) return <p className="rmi-verdict-meta">Not answered: the issue is {STATUS_LABELS[status]}, so no round is left for an answer to allow.</p>;
  switch (outcome.kind) {
    case "answered":
      if (outcome.source.kind !== "feed") return <Reply head={<>Answered {sourceText(outcome.source)}</>} at={outcome.at} text={outcome.text} />;
      if (chosenOf(decision) !== null) return null;
      return (
        <Reply
          head={
            <>
              <span className="rmi-actor">You</span> answered
            </>
          }
          at={outcome.at}
          text={outcome.text}
        />
      );
    case "withdrawn":
      return <Reply head={<>Withdrawn</>} at={outcome.at} text={outcome.reason} />;
    default:
      // why nothing: the server may be newer than this bundle for a moment after an update.
      outcome satisfies never;
      return null;
  }
}

/** Words under a settled question's options, as Markdown, headed by who or how and when. */
function Reply({ head, at, text }: { head: ReactNode; at: number; text: string }) {
  return (
    <div className="rmi-q-reply">
      <p className="rmi-decision-head">
        {head} <When at={at} />
      </p>
      <div className="rmi-decision-text">
        <TabMarkdown text={text} />
      </div>
    </div>
  );
}
