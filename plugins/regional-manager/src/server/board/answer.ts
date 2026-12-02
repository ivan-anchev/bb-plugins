// The one path an answer to a decision takes, wherever the user gave it: in its card, through the
// Board's RPC, or in the regional manager's thread or a comment, which the manager records with
// crew_record_answer. Whatever an answer gates (the cap's lock and its accept, rounds/cap.ts) is
// derived from the stored answer, so every answer stored here has the same effect.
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
  /** Reads the issues for an answer to the plugin's question at a cap, which an issue's close lapses. */
  views: Pick<CurrentViews, "whileCurrent">;
};

/**
 * What answering a decision did: stored it, with its issue's view as read just before when the
 * question is the plugin's at a cap (null for any other, which needs nothing of bb); or why it
 * didn't: it was settled already, there is none by that id, the question lapsed (lapsedText), or the
 * issues kept changing while they were read.
 */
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
    // why the question read again and answered inside the act: a close while bb is read makes the read stale, so the views it is judged by are those the answer is written beside.
    const answerUnlessLapsed = (current: readonly IssueView[]): AnswerResult => {
      const decision = asked();
      const view = current.find(({ issue }) => issue.id === decision?.issueId) ?? null;
      const lapsed = lapsedText(decision, view);
      return lapsed === null ? stored(view) : { kind: "lapsed", text: lapsed };
    };
    // why the views only for the plugin's question at a cap: no other question lapses, so answering one needs nothing of bb.
    if ((asked()?.cap ?? null) === null) return stored(null);
    return (await views.whileCurrent(id, answerUnlessLapsed))?.acted ?? { kind: "changing" };
  };
}

/**
 * Why a question no longer takes an answer: the plugin's question at an issue's cap, open, once its
 * issue closed (rounds/cap.ts stillWaits), as `view` places it. null when it takes one, or when the
 * store judges it (none by that id, or settled).
 */
function lapsedText(decision: Decision | undefined, view: IssueView | null): string | null {
  if (decision === undefined || decision.outcome !== null || view === null || stillWaits(decision, isClosed(view.status))) return null;
  return `${decision.id} no longer takes an answer: ${decision.issueId} is ${STATUS_LABELS[view.status]}, so no round is left for it to allow.`;
}
