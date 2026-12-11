import assert from "node:assert/strict";
import { test } from "node:test";
import { prsOf, type ForgeProject, type InboxPr, type Section } from "../../contract.ts";
import { repoSchema } from "../../forge/repo.ts";
import { buildSections, inboxPrs } from "../../server/inbox.ts";
import { parseSearchAnswer, parseStackAnswer, searchFinds, stackMatesOf } from "./inbox.ts";

// GitLab's answers to the inbox documents, shaped as gitlab.com serves them.
const REPO = repoSchema.parse("gitlab:gitlab.com/group/app");
const PROJECTS: ForgeProject[] = [{ id: "proj_app", name: "app", repo: REPO }];
const PROJECT_ID = 11;
const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAYS_AGO = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

type Fields = {
  state?: "opened" | "locked" | "closed" | "merged";
  draft?: boolean;
  author?: string;
  source?: string;
  target?: string;
  fork?: string;
  updatedAt?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  pipeline?: string | null;
  reviewStates?: string[];
};

function mr(iid: number, fields: Fields = {}) {
  const { state = "opened", draft = false, author = "author", source = `branch-${iid}`, target = "main", fork, updatedAt = DAYS_AGO(1) } = fields;
  return {
    iid: String(iid),
    title: `MR ${iid}`,
    draft,
    state,
    updatedAt,
    mergedAt: fields.mergedAt ?? null,
    closedAt: fields.closedAt ?? null,
    sourceBranch: source,
    targetBranch: target,
    sourceProjectId: fork === undefined ? PROJECT_ID : 99,
    targetProjectId: PROJECT_ID,
    sourceProject: { fullPath: fork ?? "group/app" },
    author: { username: author },
    headPipeline: fields.pipeline === undefined || fields.pipeline === null ? null : { status: fields.pipeline },
    reviewers: { nodes: (fields.reviewStates ?? []).map((reviewState) => ({ mergeRequestInteraction: { reviewState } })) },
  };
}

type Nodes = ReturnType<typeof mr>[];
// A last page: GitLab says there is no next one.
const lastPage = (nodes: Nodes) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
const searches = (found: Record<string, Nodes>) => ({ data: { currentUser: { username: "reader", ...Object.fromEntries(Object.entries(found).map(([name, nodes]) => [name, lastPage(nodes)])) } } });
const stackContext = (open: Nodes, merged: Nodes = []) => ({ data: { project: { open: lastPage(open), locked: lastPage([]), merged: lastPage(merged) } } });

/** What the searches in one answer find for the reader. */
function findsIn(answer: unknown) {
  const { username, searches } = parseSearchAnswer(answer);
  return searches.flatMap(({ name, first }) => searchFinds(name, first.nodes, username, REPO, NOW));
}

function sectionsOf(authored: Record<string, Nodes>, review: Record<string, Nodes>, stack = stackContext([])): Section[] {
  const found = [...findsIn(searches(authored)), ...findsIn(searches(review))];
  const { merged, paged } = parseStackAnswer(stack);
  const stackMates = stackMatesOf([...merged, ...paged.flatMap(({ first }) => first.nodes)], REPO);
  return buildSections(inboxPrs(found, stackMates, PROJECTS));
}

/** The PR numbered `number` wherever the sections list it. */
const prIn = (sections: Section[], number: number): InboxPr | undefined => sections.flatMap(prsOf).find((pr) => pr.number === number);

// Each section's items: a PR as its number, a stack as its numbers bottom first.
const listing = (sections: Section[]) =>
  Object.fromEntries(sections.map(({ key, items }) => [key, items.map((item) => (item.kind === "pr" ? item.pr.number : item.members.map((pr) => pr.number)))]));

test("Authored by me lists open and locked merge requests, and closed ones only when they closed in the window", () => {
  const sections = sectionsOf(
    { authoredOpen: [mr(1), mr(2, { draft: true })], authoredLocked: [mr(5, { state: "locked" })], authoredClosed: [mr(3, { state: "closed", closedAt: DAYS_AGO(2) }), mr(4, { state: "closed", closedAt: DAYS_AGO(9), updatedAt: DAYS_AGO(3) })], authoredMerged: [] },
    { review: [], reviewMerged: [] },
  );
  assert.deepEqual(listing(sections).authored?.sort(), [1, 2, 3, 5]);
  assert.deepEqual([1, 2, 3, 5].map((number) => prIn(sections, number)?.state), ["OPEN", "DRAFT", "CLOSED", "OPEN"]);
});

test("Needs my review lists open and locked merge requests, leaving out drafts and the reader's own", () => {
  const sections = sectionsOf(
    { authoredOpen: [], authoredClosed: [], authoredMerged: [] },
    { review: [mr(5), mr(6, { draft: true }), mr(7, { author: "reader" })], reviewLocked: [mr(8, { state: "locked" }), mr(9, { state: "locked", draft: true })], reviewMerged: [] },
  );
  assert.deepEqual(listing(sections).review?.sort(), [5, 8]);
  assert.equal(prIn(sections, 8)?.state, "OPEN");
});

test("Recently merged lists authored and review-requested merge requests that merged in the window", () => {
  const sections = sectionsOf(
    { authoredOpen: [], authoredClosed: [], authoredMerged: [mr(9, { state: "merged", mergedAt: DAYS_AGO(1) }), mr(10, { state: "merged", mergedAt: DAYS_AGO(8) })] },
    { review: [], reviewMerged: [mr(11, { state: "merged", mergedAt: DAYS_AGO(6) })] },
  );
  assert.deepEqual(listing(sections).merged, [9, 11]);
});

test("a merge request whose target branch is another's source branch sits on it in a stack", () => {
  const featureA = mr(2, { source: "feature-a" });
  const featureB = mr(3, { source: "feature-b", target: "feature-a" });
  const sections = sectionsOf({ authoredOpen: [], authoredClosed: [], authoredMerged: [] }, { review: [featureA, featureB], reviewMerged: [] }, stackContext([featureA, featureB]));
  assert.deepEqual(listing(sections).review, [[2, 3]]);
});

test("a fork's head reads <project>:<branch>, so it is never another merge request's base", () => {
  const fromFork = mr(4, { source: "feature-a", fork: "someone/app" });
  const onFeatureA = mr(5, { source: "feature-c", target: "feature-a" });
  const sections = sectionsOf({ authoredOpen: [], authoredClosed: [], authoredMerged: [] }, { review: [fromFork, onFeatureA], reviewMerged: [] }, stackContext([fromFork, onFeatureA]));
  assert.deepEqual(listing(sections).review?.sort(), [4, 5]);
  assert.equal(prIn(sections, 4)?.headRefName, "someone/app:feature-a");
});

test("a failed head pipeline flags CI, and a reviewer's request for changes flags changes requested", () => {
  const found = findsIn(searches({ review: [mr(12, { pipeline: "FAILED" }), mr(13, { pipeline: "SUCCESS", reviewStates: ["APPROVED", "REQUESTED_CHANGES"] }), mr(14, { reviewStates: ["UNREVIEWED"] })] }));
  assert.deepEqual(
    found.map(({ pr }) => [pr.number, pr.ciFailing, pr.changesRequested]),
    [
      [12, true, false],
      [13, false, true],
      [14, false, false],
    ],
  );
});
