// The one GitLab-only safety rule: GitLab runs a line of a comment that starts with `/` and a word as
// a quick action (`/approve`, `/merge`), as its author, so text the reader meant as words could
// approve or merge. Its extractor matches the command names at a line's start, in any case, then a
// space or the line's end. Rather than copy its list of names, which grows, this refuses any word
// there; a carriage return is no line break to the reader, so it is dropped first. Pure.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";

const QUICK_ACTION = /^(\/[\p{L}\p{N}\p{M}_-]+)(?: |\s*$)/mu;

/** The command GitLab would run from a line of `body`, or null when it would run none. */
export const quickActionIn = (body: string): string | null => QUICK_ACTION.exec(body.replaceAll("\r", ""))?.[1] ?? null;

// why backticks, not indenting: the comment box trims the text it sends, so an indent on the first
// line never reaches GitLab.
/** Refuses `body` when GitLab would run a line of it as a quick action, naming the command. */
export function refuseQuickActions(body: string): void {
  const command = quickActionIn(body);
  if (command !== null) throw quickActionRefusal(`GitLab would run \`${command}\` as a quick action. Put it in backticks to post it as text.`);
}

/** Refuses a review whose saved draft, written anywhere, GitLab would run as a quick action when it publishes the review. */
export function refuseQuickActionDrafts(drafts: readonly { note: string }[]): void {
  for (const { note } of drafts) {
    const command = quickActionIn(note);
    if (command !== null) {
      throw quickActionRefusal(`Your draft “${excerptOf(note)}” holds \`${command}\`, which GitLab would run as a quick action when it publishes your review. Nothing was submitted: edit or delete that draft on GitLab, then submit.`);
    }
  }
}

const quickActionRefusal = (message: string) => new Refusal({ code: "invalid", message });

// The draft's first line with text, cut to 40 characters.
function excerptOf(note: string): string {
  const line = note.split("\n").find((text) => text.trim() !== "")?.trim() ?? "";
  return line.length > 40 ? `${line.slice(0, 39)}…` : line;
}
