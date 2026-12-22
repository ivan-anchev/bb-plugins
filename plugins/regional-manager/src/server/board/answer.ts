import type { AnswerSource, Decision, DecisionId } from "../../model/decision.ts";
import { isClosed } from "../../model/issue/relations.ts";
import { STATUS_LABELS, type IssueView } from "../../model/issue/status.ts";
import type { CoordinatorId } from "../../model/role.ts";
import { stillWaits } from "../../model/verdict/rounds/cap.ts";
import type { Inbox } from "../inbox/inbox.ts";
import type { CurrentViews } from "../issues/views/current-views.ts";
import type { Store } from "../store/store.ts";

type Deps = {
  store: Pick<Store, "decisions">;
  inbox: Pick<Inbox, "settleDecision">;
  views: Pick<CurrentViews, "whileCurrent">;
};

export type AnswerResult =
  | { kind: "answered"; view: IssueView | null }
  | { kind: "already-settled" }
  | { kind: "unknown" }
  | { kind: "lapsed"; text: string }
  | { kind: "changing" };

export type Answer = (id: CoordinatorId, decisionId: DecisionId, text: string, source: AnswerSource) => Promise<AnswerResult>;

export function answerer({ store, inbox, views }: Deps): Answer {
  return async (id, decisionId, text, source) => {
    const asked = () => store.decisions(id).find((decision) => decision.id === decisionId);
    const stored = (view: IssueView | null): AnswerResult => {
      const settled = inbox.settleDecision(id, decisionId, { kind: "answered", text, source, at: Date.now() });
      return settled === "settled" ? { kind: "answered", view } : { kind: settled };
    };
    const answerUnlessLapsed = (current: readonly IssueView[]): AnswerResult => {
      const decision = asked();
      const view = current.find(({ issue }) => issue.id === decision?.issueId) ?? null;
      const lapsed = lapsedText(decision, view);
      return lapsed === null ? stored(view) : { kind: "lapsed", text: lapsed };
    };
    if ((asked()?.cap ?? null) === null) return stored(null);
    return (await views.whileCurrent(id, answerUnlessLapsed))?.acted ?? { kind: "changing" };
  };
}

function lapsedText(decision: Decision | undefined, view: IssueView | null): string | null {
  if (decision === undefined || decision.outcome !== null || view === null || stillWaits(decision, isClosed(view.status))) return null;
  return `${decision.id} no longer takes an answer: ${decision.issueId} is ${STATUS_LABELS[view.status]}, so no round is left for it to allow.`;
}
