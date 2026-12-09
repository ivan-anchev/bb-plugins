// The check in front of every GitLab write: GitLab runs a line such as `/approve` as a command
// whenever it arrives in a comment, through every API, with no way to turn that off. Pure.
//
// GitLab's extractor (lib/gitlab/quick_actions/extractor.rb) deletes every "\r", then matches
// `^/<name>` followed by a space, or by optional whitespace and the line's end, where <name> is any
// command or alias it defines, case-insensitively under Ruby's case folding (`/aßign` is
// `/assign`, `/cloſe` is `/close`). This rule names no commands: any identifier-like word after a
// slash in column one counts, so it holds for every GitLab version and edition, and for Ruby's
// folding. It makes no exemption for code blocks, quotes or HTML either: GitLab decides those with
// its own markdown parser, which this doesn't imitate. Its cost is refusing a line that starts with
// `/word ` and isn't a command; the refusal says how to write one.
//
// A change to QUICK_ACTION_LINE must pass quick-actions.test.ts, which runs every example of
// GitLab's extractor spec (fixtures/extractor-spec-examples.ts).
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";

const QUICK_ACTION_LINE = /^(\/[\p{L}\p{N}\p{M}_-]+)(?: |\s*$)/u;

/** A line of a body that GitLab could run as a quick action. `number` is 1-based. */
export type QuickActionLine = { number: number; text: string; slashWord: string };

/** The first line of `body` GitLab could run as a quick action, or null when it has none. */
export function findQuickActionLine(body: string): QuickActionLine | null {
  const lines = body.replaceAll("\r", "").split("\n");
  for (const [index, text] of lines.entries()) {
    const match = QUICK_ACTION_LINE.exec(text);
    if (match) return { number: index + 1, text, slashWord: match[1] };
  }
  return null;
}

/** Refuses a write whose body holds `line`; the reader keeps their draft and moves the slash. */
export function quickActionRefusal(line: QuickActionLine): Refusal {
  return new Refusal({
    code: "invalid",
    message: `Line ${line.number} starts with "${line.slashWord}", which GitLab runs as a quick action when it knows the command. Put a space before the slash, or wrap it in backticks.`,
  });
}
