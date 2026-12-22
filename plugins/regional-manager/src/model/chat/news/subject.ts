// What a piece of news is about: one of the manager's issues, or a short name when no issue fits
// ("the release"). A pointer to a question is about its issue. From 0.61 to 0.65 the manager named it
// in crew_reply's `about`, and a message's rows folded news by it, one row per subject; the store
// still reads those notes back (server/chat/reply/history-rows.ts). Pure: reading what was written,
// and telling two subjects apart.
import { issueIdSchema, type IssueId } from "../../issue/issue.ts";

/** An issue of the manager's board, by its id; or the manager's short name for it, as written. */
export type Subject = { kind: "issue"; issueId: IssueId } | { kind: "words"; words: string };

/** A subject that is one of the manager's issues. */
export type IssueSubject = Extract<Subject, { kind: "issue" }>;

/**
 * What a kept `about` names. Anything shaped like an issue id is an issue, in capitals whatever case
 * it was written in, so "bbp-12" and "BBP-12" are one subject. Anything else is words, kept as written.
 * why no refusals: crew_reply checked `about` as it was written, and the store reads back only that.
 */
export function parsedSubject(about: string): Subject {
  const text = about.trim();
  return ISSUE_SHAPED.test(text) ? { kind: "issue", issueId: issueIdSchema.parse(text.toUpperCase()) } : { kind: "words", words: text };
}

/** How the subject is written: the issue's id, or the words. */
export const subjectText = (subject: Subject): string => (subject.kind === "issue" ? subject.issueId : subject.words);

/** The subject as rows compare it: case set aside, so "The release" and "the release" are one. */
export const subjectKey = (subject: Subject): string => subjectText(subject).toLowerCase();

// ------------------------------------------------------------------ layer 2

/** An issue id in any case: one to three letters, a dash and a number. */
const ISSUE_SHAPED = /^[A-Za-z]{1,3}-[0-9]+$/u;
