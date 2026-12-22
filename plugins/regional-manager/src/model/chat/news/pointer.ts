import type { Decision, DecisionId } from "../../decision.ts";
import type { IssueId } from "../../issue/issue.ts";
import { issueLinkMarkdown } from "../../issue/link/issue-link.ts";
import { headline } from "../../one-line.ts";
import { PUSH_SHOWN, type Note, type NoteId } from "../note.ts";

type Pointer = Extract<Note, { asks: DecisionId }>;

type IssueQuestion = Pick<Decision, "id" | "question" | "askedAt" | "askedBy"> & { issueId: IssueId };

export function pointerOf(pluginId: string, coordinatorId: Note["coordinatorId"], asked: IssueQuestion, id: NoteId): Pointer {
  const opening = (issue: string): string => `${asked.askedBy === null ? "I have" : `${asked.askedBy} has`} a question for you on ${issue}: `;
  const room = PUSH_SHOWN - opening(asked.issueId).length;
  const summary = `${opening(issueLinkMarkdown(pluginId, { coordinatorId, issueId: asked.issueId }))}${literal(headline(asked.question, room))}`;
  return { id, coordinatorId, summary, visual: null, details: null, urgency: "now", at: asked.askedAt, about: { kind: "issue", issueId: asked.issueId }, asks: asked.id };
}

const literal = (text: string): string => text.replace(/[\\`*_[\]>]|<(?=[A-Za-z/!?])/gu, "\\$&");
