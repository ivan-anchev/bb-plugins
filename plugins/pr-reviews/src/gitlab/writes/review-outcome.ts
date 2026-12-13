// What a GitLab review submission tells the reader when GitLab didn't take all of it, from what was
// read back afterwards: an approval stands whatever follows it, GitLab publishes the drafts before it
// posts the summary, and it can answer that all went well while keeping a draft it couldn't publish.
// Pure.

/**
 * `approved`: an approval went through first. `submitted`: the drafts the review published, and
 * `left`: how many of them are still drafts afterwards. `failure`: GitLab's words for the publish,
 * or that it didn't answer; null when it answered that it published. `summary`: the review had one.
 */
export type PublishOutcome = { approved: boolean; submitted: number; left: number; failure: string | null; summary: boolean };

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

const countOf = (count: number) => (count === 1 ? "1 comment" : `${count} comments`);
