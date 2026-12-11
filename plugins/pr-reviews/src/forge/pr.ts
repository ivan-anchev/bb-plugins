// What every forge reports about PRs beyond the contract's types: the PRs the sidebar's searches
// find, and a PR's diff pinned to the two commits it was read at.
import type { InboxPr, SectionKey } from "../contract.ts";

/** A PR as its forge reports it, before the sidebar gives it a project and a section. */
export type GitHubPr = Omit<InboxPr, "projectId" | "section">;

/** A PR one of the section searches found, and the section that search fills. */
export type FoundPr = { section: SectionKey; pr: GitHubPr };

/** The two commits a PR's diff is taken between. */
export type PrCommits = { headSha: string; baseSha: string };

/** A PR's diff between the two commits it was read at. */
export type PrDiffSnapshot = PrCommits & { diff: string };
