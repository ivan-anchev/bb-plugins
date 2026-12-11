// The words a forge's pages, refusals and review prompts use for it and its pull requests. GitHub's
// are the words the plugin always used, so its strings read as they always did. Pure.
import { parseRepo, type ForgeName, type Repo } from "./repo.ts";

export type ForgeWords = {
  /** The forge: "GitHub". */
  name: string;
  /** One of its pull requests, in a sentence: "pull request". */
  item: string;
  /** The same, short: "PR". */
  short: string;
  /** What comes before a pull request's number: `#12`. */
  sigil: string;
  /** Its command-line tool: "gh". */
  cli: string;
};

const WORDS = {
  github: { name: "GitHub", item: "pull request", short: "PR", sigil: "#", cli: "gh" },
  gitlab: { name: "GitLab", item: "merge request", short: "MR", sigil: "!", cli: "glab" },
} as const satisfies Record<ForgeName, ForgeWords>;

/** The words of `forge`. */
export const forgeWords = (forge: ForgeName): ForgeWords => WORDS[forge];

/** The words of the forge `repo` is on. */
export const wordsFor = (repo: Repo): ForgeWords => forgeWords(parseRepo(repo).forge);

/** `text` with its first letter in capitals, to open a sentence: "Pull request". */
export const opening = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
