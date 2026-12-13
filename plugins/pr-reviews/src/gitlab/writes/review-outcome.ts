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

/** What to tell the reader, or null when everything was published. */
export function outcomeWords({ approved, submitted, left, failure, summary }: PublishOutcome): string | null {
  const lead = approved ? "Approved. " : "";
  if (failure === null) return left === 0 ? null : `${lead}${left} of your ${countOf(submitted)} weren't published and are still drafts. Submit them again.`;
  const said = failure.replace(/\.$/, "");
  if (submitted > 0 && left === submitted) return `${lead}Your comments were not published: ${said}. Submit them ${approved ? "as a comment" : "again"}.`;
  if (left > 0) return `${lead}${submitted - left} of your ${countOf(submitted)} were published, and ${left} are still drafts: ${said}. Submit them again.`;
  const published = submitted > 0 ? "Your comments were published, but " : "";
  return `${lead}${published}GitLab answered: ${said}. Refresh to check whether ${summary ? "your summary" : "your review"} reached it.`;
}

/** What to tell the reader when no one can tell whether the publish happened: it may still happen, so it is never sent again. */
export const unsureWords = (approved: boolean): string =>
  `${approved ? "Approved. " : ""}PR Reviews couldn't confirm that GitLab published your review, so it may have happened anyway. Refresh to check before submitting again.`;

const countOf = (count: number) => (count === 1 ? "1 comment" : `${count} comments`);
