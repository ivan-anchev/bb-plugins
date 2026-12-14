// What a GitLab review submission tells the reader when GitLab didn't take all of it, from what was
// read back afterwards: an approval stands whatever follows it, GitLab publishes the drafts before it
// posts the summary, and it can answer that all went well while keeping a draft it couldn't publish.
// A publish whose outcome no one can tell may yet happen, so it is never read back as not having. Pure.

/**
 * `approved`: an approval went through first. `submitted`: the drafts the review published, and
 * `left`: how many of them are still drafts afterwards. `failure`: GitLab's words refusing the
 * publish; null when it answered that it published. `summary`: the review had one.
 */
type PublishOutcome = { approved: boolean; submitted: number; left: number; failure: string | null; summary: boolean };

/** What to tell the reader of a publish that published something, or null when it published everything. */
export function outcomeWords({ approved, submitted, left, failure, summary }: PublishOutcome): string | null {
  const lead = approved ? "Approved. " : "";
  if (failure === null) return left === 0 ? null : `${lead}${left} of your ${countOf(submitted)} weren't published and are still drafts. Submit them again.`;
  const said = failure.replace(/\.$/, "");
  if (left > 0) return `${lead}${submitted - left} of your ${countOf(submitted)} were published, and ${left} are still drafts: ${said}. Submit them again.`;
  return `${lead}Your comments were published, but GitLab answered: ${said}. Refresh to check whether ${summary ? "your summary" : "your review"} reached it.`;
}

/** What to tell the reader of a publish GitLab refused, `failure` in its words, that left every one of the `submitted` drafts a draft. */
export function notPublishedWords(approved: boolean, submitted: number, failure: string): string {
  const what = submitted > 0 ? "Your comments were" : "Your review was";
  return `${approved ? "Approved. " : ""}${what} not published: ${failure.replace(/\.$/, "")}. Submit ${submitted > 0 ? "them" : "it"} ${approved ? "as a comment" : "again"}.`;
}

/** What to tell the reader when no one can tell whether the publish happened: it may still happen, so it is never sent again. */
export const unsureWords = (approved: boolean): string =>
  `${approved ? "Approved. " : ""}PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.`;

/** What to tell the reader when GitLab answered that it published, but reading back what it did failed with `failure`. */
export const uncheckedWords = (approved: boolean, failure: string): string =>
  `${approved ? "Approved. " : ""}GitLab published your review, but PR Reviews couldn't check that all of it went through: ${failure.replace(/\.$/, "")}. Refresh to check it.`;

/** What to tell the reader when GitLab lists them as `state`, not as requesting changes, after a publish that took `published` drafts. */
export function unrecordedWords(published: number, state: string): string {
  const comments = published > 0 ? "Your comments were published, but " : "";
  return `${comments}GitLab didn't record your request for changes: it lists you as ${state.replaceAll("_", " ")}. Request changes on GitLab.`;
}

const countOf = (count: number) => (count === 1 ? "1 comment" : `${count} comments`);
