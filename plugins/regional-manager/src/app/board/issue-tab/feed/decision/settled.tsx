import type { ReactNode } from "react";
import { sourceText, type AskedDecision } from "../../../../../model/decision.ts";
import { STATUS_LABELS, type IssueStatus } from "../../../../../model/issue/status.ts";
import { TabMarkdown } from "../../../../ui/tab-markdown/tab-markdown.tsx";
import { When } from "../byline.tsx";
import type { Chosen } from "./options/option-item.tsx";

export function chosenOf({ options, outcome }: AskedDecision): Chosen | null {
  if (outcome?.kind !== "answered" || outcome.source.kind !== "feed") return null;
  const index = options.findIndex(({ label }) => label === outcome.text);
  return index === -1 ? null : { index, at: outcome.at };
}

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
      outcome satisfies never;
      return null;
  }
}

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
