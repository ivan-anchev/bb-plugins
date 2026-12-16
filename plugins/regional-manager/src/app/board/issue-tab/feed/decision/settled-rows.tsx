// A question that takes no answer any more, in its card: answered in its card, its options with the
// one chosen marked, or the user's own words, as Markdown, once under them; answered elsewhere, in
// the manager's thread or a comment, which the manager recorded, its options unmarked and the words
// under them with where they were given; withdrawn by the manager, its options unmarked and its
// reason; lapsed, its options and why none takes an answer. The rows keep the open card's shape, so
// a choice reads as the row the user pressed, and only a press in the card marks one.
import type { ReactNode } from "react";
import { sourceText, type Answered, type AskedDecision, type Option, type Outcome } from "../../../../../model/decision.ts";
import { STATUS_LABELS, type IssueStatus } from "../../../../../model/issue/status.ts";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { shortTime } from "../../../../ui/time.ts";
import { When } from "../byline.tsx";
import { ResultGlyph } from "../round/result-glyph.tsx";

/** The option an answer chose, by its place among the options, and when it was chosen. */
type Chosen = { index: number; at: number };

/** A settled question: answered, as Answer shows it, or withdrawn, with the manager's reason. */
export function Settled({ decision, outcome }: { decision: AskedDecision; outcome: Outcome }) {
  switch (outcome.kind) {
    case "answered":
      return <Answer decision={decision} answer={outcome} />;
    case "withdrawn":
      return (
        <>
          <SettledRows options={decision.options} chosen={null} />
          <Reply head={<>Withdrawn</>} at={outcome.at} text={outcome.reason} />
        </>
      );
    default:
      // why nothing: the server may be newer than this bundle for a moment after an update.
      outcome satisfies never;
      return null;
  }
}

/**
 * An answered question. Given in its card, an answer that is one of its options shows only as that
 * option marked, and one in the user's own words, which no option matches, shows once, under the
 * options. Given elsewhere, no option is marked, as none was pressed: the words show under the
 * options, with where they were given.
 */
function Answer({ decision, answer }: { decision: AskedDecision; answer: Answered }) {
  const { source } = answer;
  if (source.kind !== "feed") {
    return (
      <>
        <SettledRows options={decision.options} chosen={null} />
        <Reply head={<>Answered {sourceText(source)}</>} at={answer.at} text={answer.text} />
      </>
    );
  }
  // why one match, by index: it marks the option and hides the words, so neither can disagree with the other.
  const index = decision.options.findIndex(({ label }) => label === answer.text);
  const chosen = index === -1 ? null : { index, at: answer.at };
  return (
    <>
      <SettledRows options={decision.options} chosen={chosen} />
      {chosen === null && (
        <Reply
          head={
            <>
              <span className="rmi-actor">You</span> answered
            </>
          }
          at={answer.at}
          text={answer.text}
        />
      )}
    </>
  );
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

/** A question at the issue's cap that the issue's close left unanswered: its options, none to press, and why. */
export function Lapsed({ decision, status }: { decision: AskedDecision; status: IssueStatus }) {
  return (
    <>
      <SettledRows options={decision.options} chosen={null} />
      <p className="rmi-verdict-meta">Not answered: the issue is {STATUS_LABELS[status]}, so no round is left for an answer to allow.</p>
    </>
  );
}

/** Rows none can press, the one the user chose (null: none) marked, with when they chose it on hover and in its name. */
function SettledRows({ options, chosen }: { options: readonly Option[]; chosen: Chosen | null }) {
  if (options.length === 0) return null;
  return (
    <ul aria-label="Options" className="rmi-q-rows" data-settled>
      {options.map(({ label }, index) =>
        index === chosen?.index ? (
          <li key={label} className="rmi-q-row" data-chosen title={`Your answer, ${shortTime(chosen.at)}`}>
            <span className="rmi-q-key">
              <ResultGlyph result="pass" />
            </span>
            <span className="rmi-q-label">{label}</span>
            <span className="sr-only">
              , your answer, <When at={chosen.at} />
            </span>
          </li>
        ) : (
          <li key={label} className="rmi-q-row">
            <span className="rmi-q-key" />
            <span className="rmi-q-label">{label}</span>
          </li>
        ),
      )}
    </ul>
  );
}
