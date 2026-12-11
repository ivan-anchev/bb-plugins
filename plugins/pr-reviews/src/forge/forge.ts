// The seam between the server and the forge a PR lives on: the operations the server calls, and
// the adapter that runs them for a repo key. GitHub's adapter is gh.ts with the fetch of a PR's
// commits; GitLab's reads the sidebar (gitlab/sidebar/), a merge request's page, diff and files
// (gitlab/mr-page/), and its discussions and drafts (gitlab/discussions/) so far, with the same
// fetch of its commits.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { CommentRequest } from "../comments/comment-schema.ts";
import type { ReviewEvent } from "../comments/review-schema.ts";
import type { PrComments } from "../comments/timeline-schema.ts";
import type { MergeMethod, PrDetail, PrSummary, StateChange } from "../contract.ts";
import * as gh from "../github/gh.ts";
import { prCommitsFetcher } from "../github/pr-commits.ts";
import * as discussions from "../gitlab/discussions/discussions.ts";
import * as mrPage from "../gitlab/mr-page/mr-page.ts";
import * as sidebar from "../gitlab/sidebar/sidebar.ts";
import type { FoundPr, ForgePr, PrCommits, PrDiffSnapshot } from "./pr.ts";
import { parseRepo, type Repo } from "./repo.ts";
import { forgeWords } from "./words.ts";

/** Everything the server asks of a forge. Each refuses with words the app can show. */
export type Forge = {
  listOpenPrs(repo: Repo): Promise<PrSummary[]>;
  /** The PRs the sidebar's searches find in `repos` at `now` (epoch ms), and their stack-mates. */
  readInbox(repos: Repo[], now: number): Promise<{ found: FoundPr[]; stackMates: ForgePr[] }>;
  viewPr(repo: Repo, number: number): Promise<PrDetail>;
  snapshotPrDiff(repo: Repo, number: number): Promise<PrDiffSnapshot>;
  readFileAt(repo: Repo, sha: string, path: string): Promise<string>;
  /** Makes the PR's two commits local to the checkout at `checkoutPath`. */
  fetchPrCommits(checkoutPath: string, number: number, commits: PrCommits): Promise<void>;
  readPrComments(repo: Repo, number: number): Promise<PrComments>;
  postComment(repo: Repo, number: number, request: CommentRequest): Promise<{ url: string }>;
  postReply(repo: Repo, number: number, commentId: number, body: string): Promise<{ url: string }>;
  postConversationComment(repo: Repo, number: number, body: string): Promise<{ url: string }>;
  addReviewComment(repo: Repo, number: number, request: CommentRequest, reviewId: string | null): Promise<void>;
  addReviewReply(threadId: string, reviewId: string, body: string): Promise<void>;
  submitReview(repo: Repo, number: number, reviewId: string | null, event: ReviewEvent, body: string): Promise<void>;
  discardReview(reviewId: string): Promise<void>;
  changePrState(repo: Repo, number: number, change: StateChange): Promise<void>;
  mergePr(repo: Repo, number: number, method: MergeMethod, headSha: string): Promise<void>;
};

const githubForge: Forge = {
  listOpenPrs: gh.listOpenPrs,
  readInbox: gh.readInbox,
  viewPr: gh.viewPr,
  snapshotPrDiff: gh.snapshotPrDiff,
  readFileAt: gh.readFileAt,
  fetchPrCommits: prCommitsFetcher(forgeWords("github")),
  readPrComments: gh.readPrComments,
  postComment: gh.postComment,
  postReply: gh.postReply,
  postConversationComment: gh.postConversationComment,
  addReviewComment: gh.addReviewComment,
  addReviewReply: gh.addReviewReply,
  submitReview: gh.submitReview,
  discardReview: gh.discardReview,
  changePrState: gh.changePrState,
  mergePr: gh.mergePr,
};

// Every GitLab write refuses until it is built.
const notBuilt = async (): Promise<never> => {
  throw new Refusal({ code: "invalid", message: "This is not built for GitLab yet." });
};

// Merging stays on GitLab: its page shows the approvals, pipelines and merge train a merge needs.
const mergeOnGitLab = async (): Promise<never> => {
  throw new Refusal({ code: "invalid", message: "Merge this on GitLab." });
};

const gitlabForge: Forge = {
  listOpenPrs: sidebar.listOpenPrs,
  readInbox: sidebar.readInbox,
  viewPr: mrPage.viewPr,
  snapshotPrDiff: mrPage.snapshotPrDiff,
  readFileAt: mrPage.readFileAt,
  // GitLab serves any commit of the project by its sha.
  fetchPrCommits: prCommitsFetcher(forgeWords("gitlab")),
  readPrComments: discussions.readPrComments,
  postComment: notBuilt,
  postReply: notBuilt,
  postConversationComment: notBuilt,
  addReviewComment: notBuilt,
  addReviewReply: notBuilt,
  submitReview: notBuilt,
  discardReview: notBuilt,
  changePrState: notBuilt,
  mergePr: mergeOnGitLab,
};

/** The forge `repo` is on. */
export function forgeFor(repo: Repo): Forge {
  const { forge } = parseRepo(repo);
  switch (forge) {
    case "github":
      return githubForge;
    case "gitlab":
      return gitlabForge;
  }
}
