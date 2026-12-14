// The seam between the server and the forge a PR lives on: the operations the server calls, and
// the adapter that runs them for a repo key. GitHub's adapter is gh.ts with the fetch of a PR's
// commits; GitLab's reads the sidebar (gitlab/sidebar/), a merge request's page, diff and files
// (gitlab/mr-page/), and its discussions and drafts (gitlab/discussions/), writes comments, reviews
// and state changes (gitlab/writes/), and fetches its commits as GitHub's does. Merging stays on
// GitLab.
import { experimental_PluginRpcRefusal as Refusal } from "@get-bb/plugin-sdk";
import type { CommentRequest, ReplyRequest } from "../comments/comment-schema.ts";
import { REVIEW_TAKEN, type ReviewSubmission, type ReviewSubmitted } from "../comments/review-schema.ts";
import type { PrComments } from "../comments/timeline-schema.ts";
import type { MergeMethod, PrDetail, PrSummary, StateChange } from "../contract.ts";
import * as gh from "../github/gh.ts";
import { prCommitsFetcher } from "../github/pr-commits.ts";
import * as discussions from "../gitlab/discussions/discussions.ts";
import * as mrPage from "../gitlab/mr-page/mr-page.ts";
import * as sidebar from "../gitlab/sidebar/sidebar.ts";
import * as comments from "../gitlab/writes/comments.ts";
import * as review from "../gitlab/writes/review.ts";
import { refuseQuickActions } from "../gitlab/writes/quick-actions.ts";
import * as state from "../gitlab/writes/state.ts";
import type { FoundPr, ForgePr, PrCommits, PrDiffSnapshot } from "./pr.ts";
import { parseRepo, type Repo } from "./repo.ts";
import { forgeWords } from "./words.ts";

/** Everything the server asks of a forge. Each refuses with words the app can show. */
export type Forge = {
  /** Refuses text the forge would do more with than post, before anything runs; the RPCs that send text check each. */
  checkText(text: string): void;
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
  postReply(repo: Repo, number: number, reply: ReplyRequest): Promise<{ url: string }>;
  postConversationComment(repo: Repo, number: number, body: string): Promise<{ url: string }>;
  addReviewComment(repo: Repo, number: number, request: CommentRequest, reviewId: string | null): Promise<void>;
  addReviewReply(repo: Repo, number: number, threadId: string, reviewId: string, body: string): Promise<void>;
  submitReview(repo: Repo, number: number, submission: ReviewSubmission): Promise<ReviewSubmitted>;
  discardReview(repo: Repo, number: number, reviewId: string): Promise<void>;
  changePrState(repo: Repo, number: number, change: StateChange): Promise<void>;
  mergePr(repo: Repo, number: number, method: MergeMethod, headSha: string): Promise<void>;
};

const githubForge: Forge = {
  checkText: () => {},
  listOpenPrs: gh.listOpenPrs,
  readInbox: gh.readInbox,
  viewPr: gh.viewPr,
  snapshotPrDiff: gh.snapshotPrDiff,
  readFileAt: gh.readFileAt,
  fetchPrCommits: prCommitsFetcher(forgeWords("github")),
  readPrComments: gh.readPrComments,
  postComment: gh.postComment,
  postReply: (repo, number, { commentId, body }) => gh.postReply(repo, number, commentId, body),
  postConversationComment: gh.postConversationComment,
  addReviewComment: gh.addReviewComment,
  addReviewReply: (_repo, _number, threadId, reviewId, body) => gh.addReviewReply(threadId, reviewId, body),
  submitReview: async (repo, number, { reviewId, event, body }) => {
    await gh.submitReview(repo, number, reviewId, event, body);
    return REVIEW_TAKEN;
  },
  discardReview: (_repo, _number, reviewId) => gh.discardReview(reviewId),
  changePrState: gh.changePrState,
  mergePr: gh.mergePr,
};

// Merging stays on GitLab: its page shows the approvals, pipelines and merge train a merge needs.
const mergeOnGitLab = async (): Promise<never> => {
  throw new Refusal({ code: "invalid", message: "Merge this on GitLab." });
};

const gitlabForge: Forge = {
  checkText: refuseQuickActions,
  listOpenPrs: sidebar.listOpenPrs,
  readInbox: sidebar.readInbox,
  viewPr: mrPage.viewPr,
  snapshotPrDiff: mrPage.snapshotPrDiff,
  readFileAt: mrPage.readFileAt,
  // GitLab serves any commit of the project by its sha.
  fetchPrCommits: prCommitsFetcher(forgeWords("gitlab")),
  readPrComments: discussions.readPrComments,
  postComment: comments.postComment,
  postReply: comments.postReply,
  postConversationComment: comments.postConversationComment,
  // GitLab keeps the reader's drafts on the merge request, not in a review with an id.
  addReviewComment: (repo, number, request) => comments.addReviewComment(repo, number, request),
  addReviewReply: (repo, number, threadId, _reviewId, body) => comments.addReviewReply(repo, number, threadId, body),
  submitReview: review.submitReview,
  discardReview: review.discardReview,
  changePrState: state.changePrState,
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
