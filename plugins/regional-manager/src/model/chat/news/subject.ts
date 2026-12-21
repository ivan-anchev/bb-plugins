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

/** The most a subject in words shows: a chip's short name, not a sentence. */
const MAX_SUBJECT_WORDS = 40;

/**
 * What `about` names, or why it is refused. Anything shaped like an issue id is an issue, in capitals
 * whatever case it was written in, so "bbp-12" and "BBP-12" are one subject; whether the board has
 * it is the caller's to ask. Anything else is words, kept as written.
 */
export function parsedSubject(about: string): Subject | { refused: string } {
  const text = about.trim();
  if (ISSUE_SHAPED.test(text)) {
    const issueId = issueIdSchema.safeParse(text.toUpperCase());
    return issueId.success ? { kind: "issue", issueId: issueId.data } : { refused: `about names ${text}, which is no issue id: an issue's number starts at 1, as in BBP-1.` };
  }
  if (text === "" || /\n/u.test(text)) return { refused: "about is an issue of yours, such as BBP-12, or a short name on one line, such as the release." };
  return text.length > MAX_SUBJECT_WORDS ? { refused: `about runs ${text.length} characters; it takes at most ${MAX_SUBJECT_WORDS}: name an issue, such as BBP-12, or give it a short name, such as the release.` } : { kind: "words", words: text };
}

/** How the subject is written: the issue's id, or the words. */
export const subjectText = (subject: Subject): string => (subject.kind === "issue" ? subject.issueId : subject.words);

/** The subject as rows compare it: case set aside, so "The release" and "the release" are one. */
export const subjectKey = (subject: Subject): string => subjectText(subject).toLowerCase();

// ------------------------------------------------------------------ layer 2

/** An issue id in any case: one to three letters, a dash and a number. */
const ISSUE_SHAPED = /^[A-Za-z]{1,3}-[0-9]+$/u;
