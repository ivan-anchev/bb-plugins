// What every forge reports about PRs beyond the contract's types: the PRs the sidebar's searches
// find, and a PR's diff pinned to the two commits it was read at.
import type { InboxPr, SectionKey } from "../contract.ts";

/** A PR as its forge reports it, before the sidebar gives it a project and a section. */
export type ForgePr = Omit<InboxPr, "projectId" | "section">;

/** A PR one of the section searches found, and the section that search fills. */
export type FoundPr = { section: SectionKey; pr: ForgePr };

/** The two commits a PR's diff is taken between. */
export type PrCommits = { headSha: string; baseSha: string };

/** A PR's diff between the two commits it was read at. */
export type PrDiffSnapshot = PrCommits & { diff: string };

/** Closed and merged PRs stay listed this long after they close or merge. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** When the sidebar's window of recently closed and merged PRs opens, at `now` (epoch ms). */
export const windowOpensAt = (now: number): number => now - RECENT_MS;

/** Whether a PR closed or merged at `endedAt` (ISO 8601, null: it hasn't) is in the window at `now`. */
export const endedRecently = (endedAt: string | null, now: number): boolean => endedAt !== null && Date.parse(endedAt) >= windowOpensAt(now);
