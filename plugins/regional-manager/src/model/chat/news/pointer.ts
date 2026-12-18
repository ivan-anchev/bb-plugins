// A pointer: the one line the plugin writes itself in a manager's chat, for a question the user was
// asked on one of the manager's issues, by the manager (crew_ask_user) or by the plugin at the
// issue's cap. The question stays whole on the issue, with its options, under Needs you; the line
// names the issue as its live link, and the question's first sentence, as written. It is now news
// about the issue (note.ts): it goes out at once, carries the waiting news with it, and leads the
// message it goes out in (batch.ts). Pure.
import type { Decision, DecisionId } from "../../decision.ts";
import type { IssueId } from "../../issue/issue.ts";
import { issueLinkMarkdown } from "../../issue/link/issue-link.ts";
import { headline } from "../../one-line.ts";
import { MAX_SUMMARY, plainParagraph, type Note, type NoteId } from "../note.ts";

/** A pointer, as the plugin keeps it once it is posted. */
export type Pointer = Extract<Note, { asks: DecisionId }>;

/** A question on an issue, as a pointer names it. */
export type IssueQuestion = Pick<Decision, "id" | "question" | "askedAt"> & { issueId: IssueId };

/**
 * The pointer to `asked`, under the plugin's id `pluginId`, which its link's route names, written at
 * the moment the question was asked. Its line shows at most the summary's limit, so it is the whole
 * push: the question's first sentence is cut to the room the opening words leave.
 */
export function pointerOf(pluginId: string, coordinatorId: Note["coordinatorId"], asked: IssueQuestion, id: NoteId): Pointer {
  const opening = (issue: string): string => `I have a question for you on ${issue}: `;
  const room = MAX_SUMMARY - opening(asked.issueId).length;
  const summary = `${opening(issueLinkMarkdown(pluginId, { coordinatorId, issueId: asked.issueId }))}${plainParagraph(headline(asked.question, room))}`;
  return { id, coordinatorId, summary, visual: null, details: null, urgency: "now", at: asked.askedAt, about: { kind: "issue", issueId: asked.issueId }, unreadSummary: null, asks: asked.id };
}
