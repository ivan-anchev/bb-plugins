import { issueIdSchema, type IssueId } from "../../issue/issue.ts";

export type Subject = { kind: "issue"; issueId: IssueId } | { kind: "words"; words: string };

export type IssueSubject = Extract<Subject, { kind: "issue" }>;

export function parsedSubject(about: string): Subject {
  const text = about.trim();
  return ISSUE_SHAPED.test(text) ? { kind: "issue", issueId: issueIdSchema.parse(text.toUpperCase()) } : { kind: "words", words: text };
}

export const subjectText = (subject: Subject): string => (subject.kind === "issue" ? subject.issueId : subject.words);

export const subjectKey = (subject: Subject): string => subjectText(subject).toLowerCase();

const ISSUE_SHAPED = /^[A-Za-z]{1,3}-[0-9]+$/u;
