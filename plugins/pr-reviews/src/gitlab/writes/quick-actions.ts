// The one GitLab-only safety rule: GitLab runs a line of a comment that starts with `/` and a word as
// a quick action (`/approve`, `/merge`), as its author, so text the reader meant as words could
// approve or merge. Its extractor matches the command names at a line's start, in any case, then a
// space or the line's end. Rather than copy its list of names, which grows, this refuses any word
// there; a carriage return is no line break to the reader, so it is dropped first. Pure.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";

const QUICK_ACTION = /^(\/[\p{L}\p{N}\p{M}_-]+)(?: |\s*$)/mu;

/** Refuses `body` when GitLab would run a line of it as a quick action, naming the command. */
export function refuseQuickActions(body: string): void {
  const command = QUICK_ACTION.exec(body.replaceAll("\r", ""))?.[1];
  if (command !== undefined) {
    throw new Refusal({ code: "invalid", message: `GitLab would run \`${command}\` as a quick action. Indent the line or put it in backticks.` });
  }
}
