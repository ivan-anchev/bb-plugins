// The words of the forge the PR on screen is on. The PR page knows its PR's repo once the PR is
// read and provides its words to every part of the page; before that, or when that read fails, the
// link that opened the page may name the forge.
import { createContext, useContext } from "react";
import type { ForgeName, Repo } from "../forge/repo.ts";
import { forgeWords, wordsFor, type ForgeWords } from "../forge/words.ts";

const ForgeWordsContext = createContext<ForgeWords | null>(null);

/** Gives the page's parts the words of its PR's forge. */
export const ForgeWordsProvider = ForgeWordsContext.Provider;

/** The words of the forge of the page's PR, which the page provides once its PR is read. */
export function useForgeWords(): ForgeWords {
  const words = useContext(ForgeWordsContext);
  if (words === null) throw new Error("Only a part of a PR page, inside its ForgeWordsProvider, names its PR.");
  return words;
}

/** What a page calls its PR: its read's repo's words, else those of the forge its link named; null when neither knows. */
export function pageWordsOf(read: Repo | undefined, linked: ForgeName | null): ForgeWords | null {
  if (read !== undefined) return wordsFor(read);
  return linked === null ? null : forgeWords(linked);
}
