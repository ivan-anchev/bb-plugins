import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { ExperimentalPanelTab, ExperimentalPanelTabs } from "@get-bb/plugin-sdk/app";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { coordinatorContract, type IssueRow } from "../../contract.ts";
import { gitPlugin } from "../../model/changes/git-plugin.ts";
import type { PrSnapshot } from "../../model/verdict/pr.ts";
import { agent, COORDINATOR, issue, opened, SHA } from "../testing/test-tab.ts";

afterEach(() => {
  cleanup();
  mock.timers.reset();
});

const near = new Map<Element, { observer: IntersectionObserver; callback: IntersectionObserverCallback }>();
class FakeIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin: string;
  readonly thresholds = [0];
  readonly #callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
    this.#callback = callback;
    this.rootMargin = options.rootMargin ?? "0px";
  }
  observe(target: Element): void {
    near.set(target, { observer: this, callback: this.#callback });
  }
  unobserve(target: Element): void {
    near.delete(target);
  }
  disconnect(): void {
    for (const [target, watcher] of near) if (watcher.observer === this) near.delete(target);
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
Object.assign(globalThis, { IntersectionObserver: FakeIntersectionObserver });

const scrolledTo: Element[] = [];
Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
  scrolledTo.push(this);
};

const { changesTab } = await import("./changes-tab.tsx");
const { paneMarker } = await import("../chat-links/panes.tsx");

const CONTRACT = { ...coordinatorContract, ...gitPlugin };
const ENV = "env_a1";
const ISSUE_ID = "BBP-9";
const PR_URL = "https://github.com/ivan-anchev/bb-plugins/pull/445";
const PR: PrSnapshot = { forge: "github", number: 445, url: PR_URL, state: "open", draft: false, review: "none", ci: "pass", headSha: SHA, failedChecks: [], diff: { additions: 439, deletions: 104, fileCount: 22 } };
const working = (fields: Partial<IssueRow> = {}) => issue(ISSUE_ID, { status: "in-progress", headline: "Working", agent: agent("a1"), ...fields });

type Tally = { insertions: number; deletions: number; fileCount: number };
const available = (allChanges: Tally, mergeBaseBranch: string | null = "main") => ({
  outcome: "available",
  workspace: {
    workingTree: { fileCount: 1, files: [{ path: "src/retry.ts", status: "modified" }] },
    checkout: { kind: "branch", branchName: "bb/retries", headSha: SHA },
    branch: { name: "bb/retries", upstream: null },
    mergeBase: mergeBaseBranch === null ? null : { mergeBaseBranch, baseRef: `origin/${mergeBaseBranch}`, aheadCount: 1, behindCount: 0, commits: [], insertions: allChanges.insertions, deletions: allChanges.deletions, lineStatsComplete: true, fileCount: allChanges.fileCount, files: [] },
    allChanges: { ...allChanges, lineStatsComplete: true },
  },
});
const GONE = { outcome: "unavailable", failure: { code: "environment_missing", workspacePath: "/tmp/gone", message: "Environment no longer exists." } };

const statusAnswer = (row: () => unknown) => (input: unknown) => Object.fromEntries(gitPlugin.status.input.parse(input).keys.map((key) => [key, row()]));

type File = { path: string; previousPath: string | null; changeKind: string; additions: number; deletions: number; binary: boolean; origin: "tracked" | "untracked"; loadMode: "auto" | "on_demand" | "too_large"; revision: string };
const file = (path: string, fields: Partial<File> = {}): File => ({ path, previousPath: null, changeKind: "modified", additions: 2, deletions: 1, binary: false, origin: "tracked", loadMode: "auto", revision: `rev-${path}`, ...fields });
const patchOf = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n-old ${path}\n+new ${path}\n+more\n`;
const listed = (files: readonly File[], initial: readonly string[] = [], truncated = false) => ({ outcome: "available", files, truncated, shortstat: ` ${files.length} files changed`, mergeBaseRef: "a1b2c3d", initialPatches: initial.map((path) => ({ path, patch: patchOf(path), truncated: false })), repos: [] });
const patchesAnswer = (calls: string[][]) => (input: unknown) => {
  const { keys } = gitPlugin.patches.input.parse(input);
  calls.push(keys);
  return Object.fromEntries(keys.map((key) => [key, { outcome: "available", patch: { path: pathOfKey(key), patch: patchOf(pathOfKey(key)), truncated: false } }]));
};
const pathOfKey = (key: string): string => {
  const [, , , path] = JSON.parse(key);
  return typeof path === "string" ? path : assert.fail(`no path in ${key}`);
};

async function changesBadge(row: IssueRow, git: { status: (input: unknown) => unknown }, environment: "ready" | "destroyed" = "ready") {
  const mounted = await opened(ISSUE_ID, [row], { git, environments: { [ENV]: environment } });
  const countsLive = row.pr === null || row.pr.state === "closed";
  if (countsLive) await waitFor(() => assert.ok(mounted.view.rpcCalls.some(({ method }) => method === "status"), "bb--git status was read"));
  await act(async () => {});
  return { ...mounted, badge: () => mounted.tab().queryByRole("button", { name: /added, .* removed/ }) };
}

test("before a pull request, an issue's changes read live from bb's git plugin, and follow its environment from uncommitted to committed", async () => {
  let tally: Tally = { insertions: 3, deletions: 1, fileCount: 2 };
  const { badge, view } = await changesBadge(working(), { status: statusAnswer(() => available(tally)) });
  assert.equal(badge()?.getAttribute("aria-label"), "3 lines added, 1 removed, in 2 files, live");
  assert.equal(badge()?.textContent, "2+3−1", "the file count and lines beside the file-diff glyph, with no word and no source");
  act(() => badge()?.focus());
  assert.equal(badge()?.parentElement?.querySelector(".rmi-tip")?.textContent, "Changes2 files · +3 −1 · live", "its tip names the source");
  tally = { insertions: 40, deletions: 7, fileCount: 5 };
  await view.experimental_invalidateRpc([`status:${ENV}`], "bb--git");
  await waitFor(() => assert.equal(badge()?.getAttribute("aria-label"), "40 lines added, 7 removed, in 5 files, live"));
});

test("an issue with no changes shows none, whether its environment counts none or it has no agent", async () => {
  const counted = await changesBadge(working(), { status: statusAnswer(() => available({ insertions: 0, deletions: 0, fileCount: 0 })) });
  assert.equal(counted.badge(), null);
  assert.equal(counted.tab().queryByText("Changes"), null);
  cleanup();
  const unstarted = await opened(ISSUE_ID, [issue(ISSUE_ID, {})], { git: { status: statusAnswer(() => assert.fail("an issue with no agent has no environment to read")) } });
  assert.equal(unstarted.tab().queryByText("Changes"), null);
});

test("with a pull request open or merged, an issue's changes are the pull request's numbers, whatever its environment counts", async () => {
  const status = statusAnswer(() => available({ insertions: 1, deletions: 1, fileCount: 1 }));
  const open = await changesBadge(working({ pr: PR }), { status });
  assert.equal(open.badge()?.getAttribute("aria-label"), "439 lines added, 104 removed, in 22 files, on PR #445");
  await open.reread([working({ pr: { ...PR, state: "merged", diff: { additions: 440, deletions: 104, fileCount: 22 } } })]);
  await waitFor(() => assert.equal(open.badge()?.getAttribute("aria-label"), "440 lines added, 104 removed, in 22 files, on PR #445"));
  cleanup();
  const closed = await changesBadge(working({ pr: { ...PR, state: "closed" } }), { status });
  assert.equal(closed.badge()?.getAttribute("aria-label"), "1 line added, 1 removed, in 1 file, live");
});

test("once its environment is gone, an issue with no pull request shows what its last done handoff recorded, and nothing when it recorded none", async () => {
  const atHandoff = { additions: 252, deletions: 28, fileCount: 9 };
  const gone = await changesBadge(working({ changesAtHandoff: atHandoff }), { status: statusAnswer(() => GONE) });
  assert.equal(gone.badge()?.getAttribute("aria-label"), "252 lines added, 28 removed, in 9 files, at its last done handoff");
  cleanup();
  const failing = await opened(ISSUE_ID, [working({ changesAtHandoff: atHandoff })], {
    git: {
      status: () => {
        throw new Error("Environment no longer exists.");
      },
    },
  });
  await waitFor(() => assert.equal(failing.tab().queryByRole("button", { name: /added, .* removed/ })?.getAttribute("aria-label"), "252 lines added, 28 removed, in 9 files, at its last done handoff"));
  cleanup();
  const none = await changesBadge(working(), { status: statusAnswer(() => GONE) });
  assert.equal(none.badge(), null);
});

const rowNames = (tab: ReturnType<typeof within>) => [...tab.getByRole("group", { name: "Properties" }).querySelectorAll(".rmi-tipped > :first-child")].map((badge) => badge.getAttribute("aria-label"));

test("the changes badge sits in the badge row right after the pull request, or after Status with none, and no strip is left under the title", async () => {
  const onPr = await changesBadge(working({ pr: PR }), { status: statusAnswer(() => available({ insertions: 1, deletions: 1, fileCount: 1 })) });
  assert.deepEqual(rowNames(onPr.tab()).slice(0, 3), ["Status: In progress", "Pull request 445, open, CI passing", "439 lines added, 104 removed, in 22 files, on PR #445"]);
  const banner = onPr.tab().getByRole("banner");
  assert.deepEqual([...banner.children].map((child) => child.className), ["rmi-issue-meta", "rmi-issue-title", "rmi-issue-headline", "rmi-badges"], "nothing between the headline and the badge row");
  assert.equal(onPr.badge()?.closest("[role=group]")?.getAttribute("aria-label"), "Properties");
  cleanup();
  const beforePr = await changesBadge(working(), { status: statusAnswer(() => available({ insertions: 3, deletions: 1, fileCount: 2 })) });
  assert.deepEqual(rowNames(beforePr.tab()).slice(0, 2), ["Status: In progress", "3 lines added, 1 removed, in 2 files, live"]);
});

test("a large change reads with thousands separators on the badge, in its tip and in its name", async () => {
  const large = { ...PR, number: 428, url: "https://github.com/ivan-anchev/bb-plugins/pull/428", diff: { additions: 5982, deletions: 5409, fileCount: 1_400 } };
  const { badge } = await changesBadge(working({ pr: large }), { status: statusAnswer(() => GONE) });
  assert.equal(badge()?.textContent, "1,400+5,982−5,409");
  assert.equal(badge()?.getAttribute("aria-label"), "5,982 lines added, 5,409 removed, in 1,400 files, on PR #428");
  act(() => badge()?.focus());
  assert.equal(badge()?.parentElement?.querySelector(".rmi-tip")?.textContent, "Changes1,400 files · +5,982 −5,409 · on PR #428");
});

test("a changes badge that goes while the pointer rests on it takes its hover along, so the focused badge keeps its tip", async () => {
  const onPr = await changesBadge(working({ pr: PR }), { status: statusAnswer(() => available({ insertions: 1, deletions: 1, fileCount: 1 })) });
  const status = onPr.tab().getByRole("img", { name: "Status: In progress" });
  act(() => status.focus());
  fireEvent.pointerEnter(onPr.badge()?.parentElement ?? assert.fail("no changes badge"));
  await onPr.reread([working({ pr: { ...PR, diff: { additions: 0, deletions: 0, fileCount: 0 } } })]);
  await waitFor(() => assert.ok(onPr.badge() === null, "the changes badge went"));
  await act(() => new Promise((resolve) => setTimeout(resolve, 450)));
  assert.equal(document.querySelector(".rmi-tip")?.textContent, "StatusIn progress");
});

const TAB_OPENED = { method: "openTab", options: { tab: { id: "changes", context: { kind: "thread" }, availability: "action" }, params: { issueId: ISSUE_ID }, title: `${ISSUE_ID} changes` } };
const ENVIRONMENT_READ = { method: "environments.get", args: [{ environmentId: ENV }] };
const environmentReads = (view: { sdkCalls: readonly { method: string }[] }) => view.sdkCalls.filter(({ method }) => method === "environments.get");
const tabsOpened = (view: { experimental_panelCalls: readonly { method: string }[] }) => view.experimental_panelCalls.filter(({ method }) => method === "openTab");
const AGENT_THREAD = "thr_a1";
const TO_AGENT = { method: "toThread", threadId: AGENT_THREAD };

const INFO_TAB: ExperimentalPanelTab = { key: "info", title: "Info", status: null, closable: false, detail: { kind: "info" } };
const DIFF_TAB: ExperimentalPanelTab = { key: "plugin-fixed:bb--git:diff", title: "Diff", status: null, closable: false, detail: { kind: "plugin", pluginId: "bb--git", tab: { id: "diff", context: { kind: "thread" }, availability: "fixed" }, params: null } };

function agentPane(tabs: readonly ExperimentalPanelTab[], refusals = 0) {
  const panel: { -readonly [K in keyof ExperimentalPanelTabs]: ExperimentalPanelTabs[K] } = { open: false, selectedKey: INFO_TAB.key, tabs };
  let refused = 0;
  const selectTab = (key: string) => {
    if (refused < refusals) {
      refused += 1;
      return false;
    }
    if (!panel.tabs.some((tab) => tab.key === key)) return false;
    panel.open = true;
    panel.selectedKey = key;
    return true;
  };
  const panelTabs: ExperimentalPanelTabs = {
    get open() {
      return panel.open;
    },
    get selectedKey() {
      return panel.selectedKey;
    },
    get tabs() {
      return panel.tabs;
    },
  };
  const view = renderSlot({ component: paneMarker.component }, { threadId: AGENT_THREAD, projectId: "prj_1", environment: null }, { experimental_panel: { selectTab }, experimental_panelTabs: panelTabs });
  return { view, panel, selections: () => view.experimental_panelCalls.filter(({ method }) => method === "selectTab") };
}

test("with its agent's environment there, the changes badge opens the agent's thread, whose pane selects bb's Diff tab until it shows, then stops", async () => {
  const { badge, view } = await changesBadge(working(), { status: statusAnswer(() => available({ insertions: 3, deletions: 1, fileCount: 2 })) });
  fireEvent.click(badge() ?? assert.fail("no changes badge"));
  await waitFor(() => assert.deepEqual(view.navigateCalls, [TO_AGENT]));
  assert.deepEqual(tabsOpened(view), []);
  assert.deepEqual(environmentReads(view), [ENVIRONMENT_READ]);
  const pane = agentPane([INFO_TAB, DIFF_TAB], 1);
  await waitFor(() => assert.deepEqual(pane.panel, { open: true, selectedKey: DIFF_TAB.key, tabs: [INFO_TAB, DIFF_TAB] }));
  assert.deepEqual(pane.selections(), [{ method: "selectTab", key: DIFF_TAB.key }, { method: "selectTab", key: DIFF_TAB.key }], "a refused selection is tried again");
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  assert.equal(pane.selections().length, 2, "a shown Diff tab is selected no more");
  pane.view.unmount();
  const later = agentPane([INFO_TAB, DIFF_TAB]);
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  assert.deepEqual(later.selections(), [], "the shown Diff tab dropped the request");
});

test("a pane with no Diff tab stops waiting for one after three seconds", async () => {
  const { badge, view } = await changesBadge(working(), { status: statusAnswer(() => available({ insertions: 3, deletions: 1, fileCount: 2 })) });
  fireEvent.click(badge() ?? assert.fail("no changes badge"));
  await waitFor(() => assert.deepEqual(view.navigateCalls, [TO_AGENT]));
  mock.timers.enable({ apis: ["setTimeout"] });
  const pane = agentPane([INFO_TAB]);
  for (let waited = 0; waited < 3000; waited += 150) await act(async () => mock.timers.tick(150));
  assert.deepEqual(pane.selections(), []);
  pane.panel.tabs = [INFO_TAB, DIFF_TAB];
  await act(async () => mock.timers.tick(150));
  assert.deepEqual(pane.selections(), [], "a Diff tab that turns up after the wait is left alone");
  assert.deepEqual(pane.panel.selectedKey, INFO_TAB.key);
});

test("with no agent environment to show bb's Diff tab, and no pull request, the changes badge opens the changes tab with what its last done handoff recorded", async () => {
  const atHandoff = { changesAtHandoff: { additions: 252, deletions: 28, fileCount: 9 } };
  const destroyed = await changesBadge(working(atHandoff), { status: statusAnswer(() => GONE) }, "destroyed");
  fireEvent.click(destroyed.badge() ?? assert.fail("no changes badge"));
  await waitFor(() => assert.deepEqual(tabsOpened(destroyed.view), [TAB_OPENED]));
  assert.deepEqual(destroyed.view.navigateCalls, []);
  cleanup();
  const unplaced = await opened(ISSUE_ID, [working({ ...atHandoff, agent: { ...agent("a1"), environmentId: null } })]);
  const badge = unplaced.tab().getByRole("button", { name: /added, .* removed/ });
  fireEvent.click(badge);
  await waitFor(() => assert.deepEqual(tabsOpened(unplaced.view), [TAB_OPENED]));
  assert.deepEqual(unplaced.view.navigateCalls, []);
  assert.deepEqual(environmentReads(unplaced.view), [], "an agent with no environment has none to read");
});

test("once its environment is gone, one click on the changes badge opens the pull request's files page instead of the tab, even before bb's git plugin answers", async () => {
  const github = await changesBadge(working({ pr: PR }), { status: () => new Promise(() => {}) }, "destroyed");
  fireEvent.click(github.badge() ?? assert.fail("no changes badge"));
  await waitFor(() => assert.deepEqual(github.view.navigateCalls, [{ method: "openUrl", url: `${PR_URL}/files` }]));
  assert.deepEqual(tabsOpened(github.view), []);
  assert.deepEqual(github.view.rpcCalls.filter(({ method }) => method === "status"), [], "the click waited on no status read");
  assert.deepEqual(environmentReads(github.view), [ENVIRONMENT_READ], "the click read the shown agent's environment");
  cleanup();
  const mrUrl = "https://gitlab.example.com/acme/webhooks/-/merge_requests/41";
  const gitlab = await changesBadge(working({ pr: { ...PR, forge: "gitlab", number: 41, url: mrUrl, unresolvedDiscussions: 0 } }), { status: statusAnswer(() => GONE) }, "destroyed");
  fireEvent.click(gitlab.badge() ?? assert.fail("no changes badge"));
  await waitFor(() => assert.deepEqual(gitlab.view.navigateCalls, [{ method: "openUrl", url: `${mrUrl}/diffs` }]));
});

test("with a pull request open and its agent's environment still there, the changes badge opens the agent's thread on bb's Diff tab, not the pull request", async () => {
  const { badge, view } = await changesBadge(working({ pr: PR }), { status: statusAnswer(() => ({ outcome: "failed", message: "Git status unavailable." })) });
  fireEvent.click(badge() ?? assert.fail("no changes badge"));
  await waitFor(() => assert.deepEqual(view.navigateCalls, [TO_AGENT]));
  assert.deepEqual(tabsOpened(view), []);
});

type Git = { status: (input: unknown) => unknown; files: (input: unknown) => unknown; patches: (input: unknown) => unknown };

function changesTabOf(row: IssueRow, git: Git) {
  return renderSlot(
    { component: changesTab.component },
    { threadId: COORDINATOR.threadId, environment: null, params: { issueId: ISSUE_ID } },
    {
      experimental_rpcContract: CONTRACT,
      rpc: {
        ...git,
        coordinators: () => ({ coordinators: [COORDINATOR], notStarted: [] }),
        board: () => ({ verify: true, ownEdits: null, prUnavailable: null, decisions: [], issues: [row] }),
      },
    },
  );
}

const sections = (view: ReturnType<typeof changesTabOf>) => [...view.container.querySelectorAll("section")].map((section) => section.getAttribute("aria-label"));
const sectionOf = (view: ReturnType<typeof changesTabOf>, path: string) => view.getByRole("region", { name: path });
const diffIn = (section: HTMLElement) => section.querySelector('[data-testid="bb-diff"]')?.textContent ?? null;

async function scrollNear(section: Element) {
  const watcher = near.get(section) ?? assert.fail("the section is not watched");
  const box = section.getBoundingClientRect();
  await act(async () => watcher.callback([{ boundingClientRect: box, intersectionRatio: 1, intersectionRect: box, isIntersecting: true, rootBounds: null, target: section, time: 0 }], watcher.observer));
}

test("the changes tab lists every changed file with its diff: small ones at once, the rest only as they scroll near", async () => {
  const filesRead: unknown[] = [];
  const patchCalls: string[][] = [];
  const files = [file("src/retry.ts"), file("src/backoff.ts", { changeKind: "added", additions: 30, deletions: 0 }), file("docs/flow.png", { binary: true, additions: 0, deletions: 0 }), file("package-lock.json", { loadMode: "too_large", additions: 9000, deletions: 4000 }), file("src/new-name.ts", { changeKind: "renamed", previousPath: "src/old-name.ts" })];
  const view = changesTabOf(working(), {
    status: statusAnswer(() => available({ insertions: 9034, deletions: 4002, fileCount: 5 })),
    files: (input) => {
      filesRead.push(input);
      return listed(files, ["src/retry.ts"]);
    },
    patches: patchesAnswer(patchCalls),
  });
  await view.findByRole("heading", { name: `${ISSUE_ID} changes` });
  assert.deepEqual(filesRead, [{ environmentId: ENV, target: { type: "all", mergeBaseBranch: "main" }, ignoreWhitespace: false }]);
  assert.deepEqual(sections(view), ["src/retry.ts", "src/backoff.ts", "docs/flow.png", "package-lock.json", "src/new-name.ts"]);
  assert.equal(view.getByRole("img", { name: "9,034 lines added, 4,002 removed, in 5 files" }).textContent, "+9,034−4,0025 files");
  assert.equal(diffIn(sectionOf(view, "src/retry.ts")), patchOf("src/retry.ts"));
  assert.equal(within(sectionOf(view, "docs/flow.png")).getByText("Binary file, not shown.").tagName, "P");
  assert.equal(within(sectionOf(view, "package-lock.json")).getByText("Too large to show here.").tagName, "P");
  assert.equal(within(sectionOf(view, "src/new-name.ts")).getByText("src/old-name.ts → src/new-name.ts").tagName, "SPAN");
  assert.equal(diffIn(sectionOf(view, "src/backoff.ts")), null);
  assert.deepEqual(patchCalls, [], "no patch is read before its file scrolls near");
  await scrollNear(sectionOf(view, "src/backoff.ts"));
  await waitFor(() => assert.equal(diffIn(sectionOf(view, "src/backoff.ts")), patchOf("src/backoff.ts")));
  assert.deepEqual(patchCalls, [[JSON.stringify([ENV, { type: "all", mergeBaseBranch: "main" }, false, "src/backoff.ts", "rev-src/backoff.ts"])]]);
  assert.equal(diffIn(sectionOf(view, "src/new-name.ts")), null);
});

test("on a large diff the changes tab says how much bb's git plugin listed, reads only the patches of files near the view, and retries a failed patch on its own", async () => {
  const patchCalls: string[][] = [];
  let failing = true;
  const files = Array.from({ length: 300 }, (_, i) => file(`src/generated/part-${String(i).padStart(3, "0")}.ts`, { additions: 400, deletions: 380 }));
  const answer = patchesAnswer(patchCalls);
  const view = changesTabOf(working(), {
    status: statusAnswer(() => available({ insertions: 300_045, deletions: 270_000, fileCount: 687 }, null)),
    files: () => listed(files, [], true),
    patches: (input) => {
      if (failing && gitPlugin.patches.input.parse(input).keys.some((key) => pathOfKey(key).endsWith("part-002.ts"))) {
        failing = false;
        throw new Error("git diff timed out");
      }
      return answer(input);
    },
  });
  await view.findByRole("heading", { name: `${ISSUE_ID} changes` });
  assert.equal(sections(view).length, 300);
  assert.equal(view.getByText(/listed only the first/).textContent, "bb's git plugin listed only the first 300 files, counted here. In all, its environment has 300,045 lines added, 270,000 removed, in 687 files.");
  assert.equal(view.getByRole("img", { name: "120,000 lines added, 114,000 removed, in 300 files" }).closest("header")?.querySelector("h2")?.textContent, "BBP-9 changes");
  await scrollNear(sectionOf(view, "src/generated/part-000.ts"));
  await scrollNear(sectionOf(view, "src/generated/part-001.ts"));
  await waitFor(() => assert.equal(diffIn(sectionOf(view, "src/generated/part-001.ts")), patchOf("src/generated/part-001.ts")));
  await scrollNear(sectionOf(view, "src/generated/part-002.ts"));
  const failed = await within(sectionOf(view, "src/generated/part-002.ts")).findByRole("alert");
  assert.match(failed.textContent ?? "", /Could not read src\/generated\/part-002\.ts: git diff timed out/);
  fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
  await waitFor(() => assert.equal(diffIn(sectionOf(view, "src/generated/part-002.ts")), patchOf("src/generated/part-002.ts")));
  assert.deepEqual(patchCalls.flat().map(pathOfKey), ["src/generated/part-000.ts", "src/generated/part-001.ts", "src/generated/part-002.ts"]);
  assert.equal(JSON.parse(patchCalls[0]?.[0] ?? "[]")[1].type, "uncommitted", "with no merge base, the tab reads the uncommitted changes");
  assert.equal(sections(view).filter((path) => path !== null && diffIn(sectionOf(view, path)) !== null).length, 3);
});

test("a file picked in the changes tab's own file list scrolls the tab to that file and reads its patch", async () => {
  const patchCalls: string[][] = [];
  const git: Git = { status: statusAnswer(() => available({ insertions: 6, deletions: 3, fileCount: 3 })), files: () => listed([file("src/a.ts"), file("src/b.ts"), file("src/c.ts")]), patches: patchesAnswer(patchCalls) };
  const view = changesTabOf(working(), git);
  await view.findByRole("heading", { name: `${ISSUE_ID} changes` });
  assert.deepEqual(scrolledTo, []);
  fireEvent.click(within(view.getByRole("group")).getByRole("button", { name: "src/b.ts" }));
  await waitFor(() => assert.deepEqual(scrolledTo, [sectionOf(view, "src/b.ts")]));
  await waitFor(() => assert.equal(diffIn(sectionOf(view, "src/b.ts")), patchOf("src/b.ts")));
  assert.deepEqual(patchCalls.flat().map(pathOfKey), ["src/b.ts"]);
  fireEvent.click(within(view.getByRole("group")).getByRole("button", { name: "src/c.ts" }));
  await waitFor(() => assert.deepEqual(scrolledTo, [sectionOf(view, "src/b.ts"), sectionOf(view, "src/c.ts")]));
  await waitFor(() => assert.equal(diffIn(sectionOf(view, "src/c.ts")), patchOf("src/c.ts")));
  assert.equal(diffIn(sectionOf(view, "src/b.ts")), patchOf("src/b.ts"), "a file scrolled away from keeps its diff");
});

test("once its environment is gone, the changes tab points to the pull request's files page, and with none to what its last done handoff recorded", async () => {
  const noFiles = () => assert.fail("a gone environment has no files to list");
  const withPr = changesTabOf(working({ pr: PR }), { status: statusAnswer(() => GONE), files: noFiles, patches: noFiles });
  const failure = await withPr.findByRole("alert");
  assert.match(failure.textContent ?? "", /Could not read BBP-9's environment: Environment no longer exists\./);
  assert.equal(withPr.getByRole("link", { name: "Open PR #445's files" }).getAttribute("href"), `${PR_URL}/files`);
  cleanup();
  const withoutPr = changesTabOf(working({ changesAtHandoff: { additions: 252, deletions: 28, fileCount: 9 } }), { status: statusAnswer(() => GONE), files: noFiles, patches: noFiles });
  await withoutPr.findByRole("alert");
  assert.equal(withoutPr.getByRole("img", { name: "252 lines added, 28 removed, in 9 files" }).closest("p")?.textContent, "At its last done handoff: +252−289 files");
  assert.equal(withoutPr.queryByRole("link"), null);
});

test("the changes tab shows bb's git plugin's failure to list the files beside a Retry that reads them again", async () => {
  let listing = false;
  const view = changesTabOf(working(), {
    status: statusAnswer(() => available({ insertions: 2, deletions: 1, fileCount: 1 })),
    files: () => (listing ? listed([file("src/retry.ts")], ["src/retry.ts"]) : { outcome: "unavailable", failure: { code: "git_failed", workspacePath: "/w", message: "git exited 128" } }),
    patches: () => assert.fail("no patch is read"),
  });
  const failure = await view.findByRole("alert");
  assert.match(failure.textContent ?? "", /Could not read BBP-9's changes: git exited 128/);
  listing = true;
  fireEvent.click(within(failure).getByRole("button", { name: "Retry" }));
  await waitFor(() => assert.equal(diffIn(sectionOf(view, "src/retry.ts")), patchOf("src/retry.ts")));
});
