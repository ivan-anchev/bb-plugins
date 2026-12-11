// Makes a PR's head and base commits local to the project's repository before a review thread
// starts, because the review thread's sandbox cannot reach GitHub. Each commit lands in a
// plugin-owned ref, so git keeps it, and the review worktree (made from the same repository)
// can check it out.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { PrCommits } from "../forge/pr.ts";
import type { ForgeWords } from "../forge/words.ts";
import { firstLine, parseHostCommandFailure, runHostCommand } from "../forge/host-command.ts";

// Fetched by sha, not by branch, so the refs hold exactly the commits the pinned diff was read
// at: a push after the snapshot cannot move them. GitHub serves any commit reachable from the
// repo's refs, a fork's PR head included (through refs/pull/<n>/head).
/** The fetch of a PR's commits, its refusal in the `words` of the PR's forge. */
export function prCommitsFetcher({ short, sigil }: ForgeWords) {
  return async (checkoutPath: string, number: number, { headSha, baseSha }: PrCommits): Promise<void> => {
    const refspecs = [`+${headSha}:refs/pr-reviews/${number}/head`, `+${baseSha}:refs/pr-reviews/${number}/base`];
    try {
      await runHostCommand("git", ["-C", checkoutPath, "fetch", "--no-tags", "--quiet", "origin", ...refspecs]);
    } catch (error) {
      const { stderr } = parseHostCommandFailure(error);
      throw new Refusal({ code: "invalid", message: `Could not fetch ${short} ${sigil}${number}'s commits: ${firstLine(stderr) ?? "git fetch failed."}` });
    }
  };
}
