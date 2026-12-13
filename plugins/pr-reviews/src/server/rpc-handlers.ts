// RPC handlers: resolve the project to its repo, read its forge with each PR's review state, read
// the sidebar's PRs across projects and forges, stored guides, a PR's live diff and its
// comments, record the PR pages the reader opens, hand review actions to `reviews`, post the
// comments a reader chose to, alone or in their pending review, which they submit or discard, and
// change or merge a PR. A thin shell; the logic lives in the modules it calls.
import { experimental_PluginRpcRefusal as Refusal, type BbPluginApi, type ExperimentalPluginRpcHandlersWithContext } from "@get-bb/plugin-sdk";
import { commentsTag, INBOX_TAG, prReviewsContract, prsOf, repoTag, VISITS_TAG, type ForgeProject, type MergeMethod, type StateChange, type UnreadableProject } from "../contract.ts";
import { parsePrDiff } from "../diff/parse-pr-diff.ts";
import { forgeFor } from "../forge/forge.ts";
import type { PrDiffSnapshot } from "../forge/pr.ts";
import { projectRepo, type ProjectRepo } from "../forge/project/project-repo.ts";
import { repoKey, type Repo } from "../forge/repo.ts";
import { wordsFor } from "../forge/words.ts";
import { buildSections, inboxPrs } from "./inbox.ts";
import { readInboxes } from "./read-inbox.ts";
import type { ReviewReader } from "./review-reader.ts";
import type { PrRef, Reviews } from "./reviews.ts";
import { createSidebarCatchUp } from "./sidebar-catch-up.ts";
import type { Store } from "./store.ts";

// A deleted project reads as one without a remote.
const NO_REMOTE: ProjectRepo = { kind: "none" };

type Handlers = ExperimentalPluginRpcHandlersWithContext<typeof prReviewsContract>;

// The parts of bb the handlers use, down to the fields they read.
type Bb = {
  sdk: { projects: { list(): Promise<readonly ({ id: string; name: string } & Parameters<typeof projectRepo>[0])[]> } };
  rpc: Pick<BbPluginApi["rpc"], "experimental_invalidate">;
  onDispose: BbPluginApi["onDispose"];
};

/** A write's PR, and the repo the page showed it in. */
type WriteTarget = { projectId: string; number: number; repo: Repo };

type Deps = { bb: Bb; store: Pick<Store, "guide" | "snapshotFiles" | "saveVisit" | "visits">; reader: ReviewReader; reviews: Reviews };

export function createRpcHandlers({ bb, store, reader, reviews }: Deps): Handlers {
  // One project's unreadable remote is reported beside the others, never failing the read.
  async function forgeProjects(): Promise<{ projects: ForgeProject[]; unreadable: UnreadableProject[] }> {
    const projects = await bb.sdk.projects.list();
    const reads = await Promise.all(projects.map(async ({ id, name, ...project }) => ({ id, name, read: await projectRepo(project) })));
    return {
      projects: reads.flatMap(({ id, name, read }) => (read.kind === "github" || read.kind === "gitlab" ? [{ id, name, repo: read.repo }] : [])),
      unreadable: reads.flatMap(({ id, name, read }) => (read.kind === "unreadable" ? [{ id, name, message: read.message }] : [])),
    };
  }

  async function readSidebar() {
    const { projects, unreadable } = await forgeProjects();
    const read = await readInboxes(projects, Date.now());
    return { sections: buildSections(inboxPrs(read.found, read.stackMates, projects)), unreadable: [...unreadable, ...read.unreadable] };
  }

  const sidebarCatchUp = createSidebarCatchUp({
    readListed: async () => (await readSidebar()).sections.flatMap(prsOf),
    invalidate: () => bb.rpc.experimental_invalidate([INBOX_TAG]),
  });
  bb.onDispose(sidebarCatchUp.dispose);

  // The page header reads the PR under its repo's tag, and the sidebar under its own, so both
  // show the new state. The sidebar reads GitHub's search, which can still list the old state at
  // first: the catch-up has it read again once the search lists the new one.
  function stateChanged(repo: Repo, number: number, change: StateChange | MergeMethod): void {
    bb.rpc.experimental_invalidate([repoTag(repo), INBOX_TAG]);
    sidebarCatchUp.follow(repo, number, change);
  }

  async function repoOf(projectId: string): Promise<Repo> {
    const project = (await bb.sdk.projects.list()).find((candidate) => candidate.id === projectId);
    const read = project === undefined ? NO_REMOTE : await projectRepo(project);
    switch (read.kind) {
      case "github":
      case "gitlab":
        return read.repo;
      case "none":
        throw new Refusal({ code: "not_found", message: "That project has no GitHub remote." });
      case "unreadable":
        throw new Refusal({ code: "invalid", message: read.message });
    }
  }

  async function prRef({ projectId, number }: { projectId: string; number: number }): Promise<PrRef> {
    return { projectId, repo: await repoOf(projectId), number };
  }

  /**
   * The repo a write goes to: the project's, and only while it is still the repo the page showed
   * (`target.repo`), so a remote changed since the page loaded never sends the write to another
   * repo's PR of that number. `texts` are checked for that forge first: the check needs no CLI, so a
   * text the forge would run refuses before even glab's sign-in is asked about the project.
   */
  async function writeRepo(target: WriteTarget, texts: readonly string[]): Promise<Repo> {
    for (const text of texts) forgeFor(target.repo).checkText(text);
    const repo = await repoOf(target.projectId);
    if (repoKey(repo) !== repoKey(target.repo)) {
      throw new Refusal({ code: "conflict", message: "This project's remote has changed since the page loaded. Refresh, then try again." });
    }
    return repo;
  }

  // The PR's comments re-read once the forge has the comment, so it shows in place, and after a
  // refusal too: GitHub may refuse one because of a review made pending elsewhere, which the box
  // then offers to add to, or refuse having started a pending review for a comment it couldn't place.
  async function posted<Result>(target: WriteTarget, texts: readonly string[], post: (repo: Repo) => Promise<Result>): Promise<Result> {
    const repo = await writeRepo(target, texts);
    try {
      return await post(repo);
    } finally {
      bb.rpc.experimental_invalidate([commentsTag(target)]);
    }
  }

  // The PR's comments, and the PR with its reviewers' states, re-read once the forge has submitted
  // or discarded the review, and after a refusal too: GitLab may have published part of a review
  // before refusing the rest, and the refusal says which.
  async function reviewed(target: WriteTarget, texts: readonly string[], write: (repo: Repo) => Promise<void>): Promise<Record<string, never>> {
    const repo = await writeRepo(target, texts);
    try {
      await write(repo);
      return {};
    } finally {
      bb.rpc.experimental_invalidate([commentsTag(target), repoTag(repo)]);
    }
  }

  return {
    inbox: readSidebar,

    visits: async () => ({ visits: store.visits() }),

    // Timed at the opening, before the remote read: a page opened earlier, whose project's remote
    // reads slower, still records the earlier visit.
    async recordVisit({ projectId, number }) {
      const openedAt = Date.now();
      store.saveVisit({ projectId, repo: await repoOf(projectId), number, openedAt });
      bb.rpc.experimental_invalidate([VISITS_TAG]);
      return {};
    },

    async pullRequests({ projectId }) {
      const repo = await repoOf(projectId);
      const prs = await forgeFor(repo).listOpenPrs(repo);
      return { repo, rows: await reader.withReviews(repo, prs) };
    },

    async pullRequest({ projectId, number }) {
      const repo = await repoOf(projectId);
      return { repo, ...(await reader.pullRequest(repo, number)) };
    },

    async guide({ projectId, number, headSha }) {
      const key = { repo: await repoOf(projectId), number, headSha };
      const record = store.guide(key);
      if (record === null) throw new Refusal({ code: "not_found", message: `This ${wordsFor(key.repo).short} has no guide for that commit.` });
      return { record, files: store.snapshotFiles(key) };
    },

    async changes({ projectId, number }) {
      const repo = await repoOf(projectId);
      return changesOf(repo, await forgeFor(repo).snapshotPrDiff(repo, number));
    },

    async fileContent({ projectId, sha, path }) {
      const repo = await repoOf(projectId);
      return { content: await forgeFor(repo).readFileAt(repo, sha, path) };
    },

    startReview: async (input) => reviews.start(await prRef(input)),

    async cancelReview(input) {
      await reviews.cancel(await prRef(input));
      return {};
    },

    async nudgeReview(input) {
      await reviews.nudge(await prRef(input));
      return {};
    },

    updateGuide: async (input) => reviews.update(await prRef(input)),

    async askAboutFinding({ projectId, number, headSha, findingIndex, question }) {
      await reviews.ask({ repo: await repoOf(projectId), number, headSha }, findingIndex, question);
      return {};
    },

    async askAboutLines({ quote, question, ...input }) {
      await reviews.askAboutLines(await prRef(input), quote, question);
      return {};
    },

    async askAboutGitHubThread({ thread, question, ...input }) {
      await reviews.askAboutGitHubThread(await prRef(input), thread, question);
      return {};
    },

    async comments({ projectId, number }) {
      const repo = await repoOf(projectId);
      return forgeFor(repo).readPrComments(repo, number);
    },

    // The repo is the project's, read here and checked against the page's (writeRepo).
    postComment: ({ request, ...target }) => posted(target, [request.body], (repo) => forgeFor(repo).postComment(repo, target.number, request)),

    replyToThread: ({ threadId, commentId, body, ...target }) => posted(target, [body], (repo) => forgeFor(repo).postReply(repo, target.number, { threadId, commentId, body })),

    postConversationComment: ({ body, ...target }) => posted(target, [body], (repo) => forgeFor(repo).postConversationComment(repo, target.number, body)),

    async changePrState({ change, ...target }) {
      const repo = await writeRepo(target, []);
      await forgeFor(repo).changePrState(repo, target.number, change);
      stateChanged(repo, target.number, change);
      return {};
    },

    async mergePr({ method, headSha, ...target }) {
      const repo = await writeRepo(target, []);
      const { number } = target;
      await forgeFor(repo).mergePr(repo, number, method, headSha);
      stateChanged(repo, number, method);
      return {};
    },

    addToReview: ({ request, reviewId, ...target }) =>
      posted(target, [request.body], async (repo) => {
        await forgeFor(repo).addReviewComment(repo, target.number, request, reviewId);
        return {};
      }),

    addReplyToReview: ({ threadId, reviewId, body, ...target }) =>
      posted(target, [body], async (repo) => {
        await forgeFor(repo).addReviewReply(repo, target.number, threadId, reviewId, body);
        return {};
      }),

    submitReview: ({ reviewId, event, body, headSha, ...target }) => reviewed(target, [body], (repo) => forgeFor(repo).submitReview(repo, target.number, { reviewId, event, body, headSha })),

    discardReview: ({ reviewId, ...target }) => reviewed(target, [], (repo) => forgeFor(repo).discardReview(repo, target.number, reviewId)),
  };
}

// A diff the parser refuses (cut short, or a file name it can't read) is a failed read the
// Changes tab shows, not a crash.
function changesOf(repo: Repo, { headSha, diff }: PrDiffSnapshot) {
  try {
    return { headSha, files: parsePrDiff(diff) };
  } catch (error) {
    const { name, short } = wordsFor(repo);
    throw new Refusal({ code: "invalid", message: `${name}'s diff of this ${short} could not be read. ${error instanceof Error ? error.message : String(error)}` });
  }
}
