// What a GitLab review submission tells the reader when GitLab didn't take all of it, or no one can
// tell whether it did: an approval stands whatever follows it, GitLab publishes the drafts before it
// posts the summary, and it can answer that all went well while keeping a draft it couldn't publish.
// Each function words one outcome review.ts's settlePublish has already chosen. Pure.

const lead = (approved: boolean) => (approved ? "Approved. " : "");

/** A publish GitLab refused in `failure`'s words that left every one of the `submitted` drafts a draft. */
export function notPublishedWords(approved: boolean, submitted: number, failure: string): string {
  const what = submitted > 0 ? "Your comments were" : "Your review was";
  return `${lead(approved)}${what} not published: ${saidOf(failure)}. Submit ${submitted > 0 ? "them" : "it"} ${approved ? "as a comment" : "again"}.`;
}

/** A publish GitLab refused in `failure`'s words after it published some of the `submitted` drafts, leaving `left`. */
export const partlyPublishedWords = (approved: boolean, submitted: number, left: number, failure: string): string =>
  `${lead(approved)}${submitted - left} of your ${countOf(submitted)} ${wasOrWere(submitted - left)} published, and ${stillDrafts(left)}: ${saidOf(failure)}. Submit ${themOrIt(left)} again.`;

/** A publish GitLab refused in `failure`'s words after it published every draft: the summary, or the verdict, may not have gone. */
export const restRefusedWords = (approved: boolean, failure: string, summary: boolean): string =>
  `${lead(approved)}Your comments were published, but GitLab answered: ${saidOf(failure)}. Refresh to check whether ${summary ? "your summary" : "your review"} reached it.`;

/** A publish GitLab answered as done that left `left` of the `submitted` drafts. */
export const draftsKeptWords = (approved: boolean, submitted: number, left: number): string =>
  `${lead(approved)}${left} of your ${countOf(submitted)} ${left === 1 ? "wasn't published and is still a draft" : "weren't published and are still drafts"}. Submit ${themOrIt(left)} again.`;

/** A publish no one can tell happened: it may still happen, so it is never sent again. */
export const unsureWords = (approved: boolean): string =>
  `${lead(approved)}PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.`;

/** A publish GitLab answered as done, whose read back failed with `failure`. */
export const uncheckedWords = (approved: boolean, failure: string): string =>
  `${lead(approved)}GitLab published your review, but PR Reviews couldn't check that all of it went through: ${saidOf(failure)}. Refresh to check it.`;

/** A request for changes GitLab didn't record, listing the reader as `state`, after a publish of `published` drafts. */
export function unrecordedWords(published: number, state: string): string {
  const comments = published > 0 ? "Your comments were published, but " : "";
  return `${comments}GitLab didn't record your request for changes: it lists you as ${state.replaceAll("_", " ")}. Request changes on GitLab.`;
}

const saidOf = (failure: string) => failure.replace(/\.$/, "");

const countOf = (count: number) => (count === 1 ? "1 comment" : `${count} comments`);

const wasOrWere = (count: number) => (count === 1 ? "was" : "were");

const stillDrafts = (count: number) => (count === 1 ? "1 is still a draft" : `${count} are still drafts`);

const themOrIt = (count: number) => (count === 1 ? "it" : "them");
