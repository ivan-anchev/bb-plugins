// What a search says to the regional manager: issue_search's result, and the lines issue_create adds
// about earlier issues that may bear on a new one. One line per issue, where it stands or how it
// ended, plus the line that matched when its own line doesn't show it; issue_read gives it whole.
import { handoffBody } from "../../../model/agent/handoff.ts";
import { PIPELINES } from "../../../model/issue/kind.ts";
import { headlineText, STATUS_LABELS } from "../../../model/issue/status.ts";
import type { Found } from "./issue-search.ts";

/** The most issues issue_search lists. */
const MAX_LISTED = 12;

/** The most earlier issues issue_create names. */
const MAX_RELATED = 3;

/** issue_search's result: the best MAX_LISTED of the issues found, and how many more matched; or that none did. */
export function searchText(query: string, found: readonly Found[]): string {
  if (found.length === 0) return `No issue of yours matches "${query}". Try other words, or an issue id such as BBP-4.`;
  const head = `${found.length === 1 ? "1 issue matches" : `${found.length} issues match`} "${query}", best first. Read one whole with issue_read.`;
  const more = found.length > MAX_LISTED ? [`${found.length - MAX_LISTED} more match: add words to narrow it.`] : [];
  return [head, found.slice(0, MAX_LISTED).map(foundLines).join("\n"), ...more].join("\n\n");
}

/**
 * What issue_create adds: the best MAX_RELATED of the earlier issues found (every match, best
 * first) that share two or more distinct words with the new title, or null when none does. why
 * two: one shared word ("board", "retries") matches half the board.
 */
export function relatedText(found: readonly Found[]): string | null {
  const related = found.filter(({ shared }) => shared >= 2).slice(0, MAX_RELATED);
  if (related.length === 0) return null;
  return `Earlier issues that may bear on it:\n${related.map(foundLines).join("\n")}\nRead those that matter with issue_read, and put what its agent needs from them, such as a report's file, in its brief.`;
}

/**
 * An issue as a search line: its id, title, kind, status and parent, how it stands or ended, its
 * report's file, how many decisions it has, and the line that matched when its own doesn't show it.
 */
function foundLines({ searchable: { read, decisions }, because }: Found): string {
  const { view, record } = read;
  const { issue } = view;
  const under = issue.parentId === null ? "" : `, under ${issue.parentId}`;
  const report = record.flatMap(({ handoff }) => handoffBody(handoff).report?.file ?? []).at(-1) ?? null;
  const parts = [
    `- ${issue.id} "${issue.title}" (${PIPELINES[issue.kind].label}, ${STATUS_LABELS[view.status]}${under}): ${headlineText(view)}`,
    ...(report === null ? [] : [`report ${report}`]),
    ...(decisions.length === 0 ? [] : [decisions.length === 1 ? "1 decision" : `${decisions.length} decisions`]),
  ];
  return because === null ? parts.join("; ") : `${parts.join("; ")}\n  matched: ${because}`;
}
