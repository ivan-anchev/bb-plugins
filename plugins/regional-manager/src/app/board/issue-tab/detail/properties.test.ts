import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { IssueFeed } from "../../../../contract.ts";
import { jiraTicketSchema } from "../../../../model/issue/jira/jira-ticket.ts";
import type { PrSnapshot } from "../../../../model/verdict/pr.ts";
import { sidebarThread } from "../../../test-sidebar.ts";
import { agent, assignee, FEED, issue, opened, SHA } from "../../../testing/test-tab.ts";

afterEach(() => {
  cleanup();
  mock.timers.reset();
});

let reduce = true;
Object.assign(globalThis, { matchMedia: () => ({ get matches() { return reduce; }, addEventListener() {}, removeEventListener() {} }) });

let frames = 0;
const askFrame = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) => {
  frames += 1;
  return askFrame(callback);
};

type Drawn = Pick<CanvasRenderingContext2D, "setTransform" | "clearRect" | "beginPath" | "arc" | "stroke" | "fillRect" | "getImageData" | "lineWidth" | "lineCap" | "strokeStyle" | "fillStyle">;
const arcs: { from: number; to: number }[] = [];
const DEG = 180 / Math.PI;
const context: Drawn = {
  setTransform() {},
  clearRect() {},
  beginPath() {},
  stroke() {},
  fillRect() {},
  arc(_x, _y, _r, start, end) {
    arcs.push({ from: start * DEG + 90, to: end * DEG + 90 });
  },
  getImageData: () => ({ data: new Uint8ClampedArray([200, 200, 200, 255]), width: 1, height: 1, colorSpace: "srgb" }),
  lineWidth: 1,
  lineCap: "butt",
  strokeStyle: "",
  fillStyle: "",
};
Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value: () => context });

const at = (hhmm: string) => Date.parse(`2026-11-25T${hhmm}:00Z`);
const PR: PrSnapshot = { forge: "github", number: 246, url: "https://github.com/ivan-anchev/bb-plugins/pull/246", state: "merged", draft: false, review: "approved", ci: "pass", headSha: SHA, failedChecks: [], diff: null };
const BBP_76 = issue("BBP-76", { title: "Rounds 01: cap an issue at three failed verdicts", status: "done", headline: "Merged #246", agent: agent("a71"), pr: PR });
const BBP_76_AGENTS = [assignee("a68", "claude-code", at("20:09")), assignee("a71", "claude-code", at("21:04"))];

const feedWith = (agents: IssueFeed["agents"]) => () => ({ ...FEED, agents });
const quietFeedWith = (agents: IssueFeed["agents"]) => () => ({ ...FEED, agents, entries: [] });
const live = (threadId: string, status: PluginSidebarThread["status"]): PluginSidebarThread => ({ ...sidebarThread(threadId, threadId), status });

const head = (tab: ReturnType<typeof within>) => within(tab.getByRole("banner"));
const badgeRow = (tab: ReturnType<typeof within>) => tab.getByRole("group", { name: "Properties" });
const badges = (tab: ReturnType<typeof within>) => [...badgeRow(tab).querySelectorAll(".rmi-tipped > :first-child")];
const names = (tab: ReturnType<typeof within>) => badges(tab).map((badge) => badge.getAttribute("aria-label"));
const chips = (tab: ReturnType<typeof within>) => [...badgeRow(tab).querySelectorAll(".rmi-assignee")];
const tipOf = (badge: Element) => badge.parentElement?.querySelector(".rmi-tip")?.textContent ?? null;

test("the head is one row of badges with no labels: Status, Pull request, then each assignee, BBP-76's a71 before a68, each only its provider's mark and its id", async () => {
  const { tab } = await opened("BBP-76", [BBP_76], { feedOf: feedWith(BBP_76_AGENTS) });
  assert.deepEqual(names(tab()), ["Status: Done", "Pull request 246, merged, CI passing", "a71, Claude Code, not working. Open its thread", "a68, Claude Code, not working. Open its thread"]);
  assert.equal(tab().getByRole("banner").querySelectorAll("dl, dt, dd").length, 0, "no labelled list is left");
  assert.ok(head(tab()).getByRole("img", { name: "Status: Done" }));
  assert.ok(head(tab()).getByRole("link", { name: "Pull request 246, merged, CI passing" }));

  const shown = chips(tab());
  assert.deepEqual(shown.map((chip) => chip.textContent), ["a71", "a68"], "the latest to end first, and nothing but the id in words: no model, reasoning or state");
  for (const chip of shown) {
    assert.deepEqual([...chip.children].map((child) => child.className), ["rmi-assignee-mark", "rmi-assignee-id"]);
    assert.equal(chip.querySelector("[data-provider-id]")?.getAttribute("data-provider-id"), "claude-code");
    assert.ok(chip.hasAttribute("data-earlier"), "neither holds the issue: both in subtle ink");
  }
});

test("a holder leads the agents that ended, and only the holder is drawn as holding", async () => {
  const agents = [assignee("a3", "codex", 3_000), assignee("a4", "claude-code", null), assignee("a2", "claude-code", 2_000)];
  const { tab } = await opened("WEB-1", [issue("WEB-1", { status: "in-progress" })], { feedOf: feedWith(agents) });
  const shown = chips(tab());
  assert.deepEqual(shown.map((chip) => [chip.textContent, chip.hasAttribute("data-earlier")]), [["a4", false], ["a3", true], ["a2", true]]);
});

test("a parent has no assignee badge, and no agent of its sub-issues shows anywhere in its head; an issue no agent took shows only its status", async () => {
  const parent = issue("WEB-1", { subIssues: { done: 0, total: 2 }, status: "in-progress" });
  const subs = [issue("WEB-2", { parentId: parent.id, agent: agent("a89"), status: "in-progress" }), issue("WEB-3", { parentId: parent.id, agent: agent("a90"), status: "in-progress" })];
  const { tab } = await opened("WEB-1", [parent, ...subs], { feedOf: feedWith([]), live: [live("thr_a89", "active")] });
  assert.deepEqual(names(tab()), ["Status: In progress"]);
  const banner = tab().getByRole("banner");
  assert.equal(banner.querySelectorAll(".rmi-assignee, [data-provider-id], canvas").length, 0);
  assert.doesNotMatch(banner.textContent ?? "", /a89|a90/);
  cleanup();

  const { tab: unstarted } = await opened("WEB-4", [issue("WEB-4", {})], { feedOf: feedWith([]) });
  assert.deepEqual(names(unstarted()), ["Status: Todo"]);
  assert.deepEqual(chips(unstarted()), []);
});

test("a chip is a tab stop naming its id, provider and whether it works, and opens its thread; one whose thread is gone is a tab stop but no button", async () => {
  const agents = [assignee("a7", "claude-code", 1_000), assignee("a8", "codex", 2_000), assignee("a9", "claude-code", null)];
  const deleted: IssueFeed["agents"][number] = { ...assignee("a7", "claude-code", 1_000), threadId: null };
  const { view, tab } = await opened("WEB-1", [issue("WEB-1", { status: "in-progress" })], { feedOf: feedWith([deleted, ...agents.slice(1)]), live: [live("thr_a9", "active"), live("thr_a8", "idle")] });
  const buttons = head(tab()).getAllByRole("button");
  assert.deepEqual(
    buttons.map((button) => [button.getAttribute("aria-label"), button.tabIndex]),
    [
      ["a9, Claude Code, working. Open its thread", 0],
      ["a8, Codex, not working. Open its thread", 0],
    ],
  );
  fireEvent.click(head(tab()).getByRole("button", { name: "a8, Codex, not working. Open its thread" }));
  assert.deepEqual(view.navigateCalls, [{ method: "toThread", threadId: "thr_a8" }]);

  const gone = chips(tab()).at(-1) ?? assert.fail("no chip");
  assert.deepEqual([gone.tagName, gone.getAttribute("aria-label"), gone.textContent], ["SPAN", "a7, Claude Code, not working", "a7"]);
  assert.ok(gone.closest("button") === null, "inside no button");
  assert.ok(gone instanceof HTMLElement && gone.tabIndex === 0, "still a tab stop, so its label can be reached");
  gone.focus();
  assert.ok(document.activeElement === gone, "focus reaches it");
});

test("an agent bb runs a turn of has the ring and one at rest has none; an unknown status counts as at rest", async () => {
  reduce = false;
  frames = 0;
  const statusFromNewerBb = { ...live("thr_a3", "idle"), status: "compacting" } as unknown as PluginSidebarThread;
  const agents = [assignee("a1", "claude-code", 1_000), assignee("a2", "claude-code", 2_000), assignee("a3", "claude-code", 3_000), assignee("a4", "claude-code", null)];
  const { tab } = await opened("WEB-1", [issue("WEB-1", { status: "in-progress" })], { feedOf: quietFeedWith(agents), live: [live("thr_a4", "starting"), live("thr_a2", "idle"), live("thr_a1", "stopping"), statusFromNewerBb] });
  const ringed = chips(tab()).map((chip) => [chip.textContent, chip.querySelector("canvas.rmi-assignee-ring") !== null]);
  assert.deepEqual(ringed, [["a4", true], ["a3", false], ["a2", false], ["a1", true]]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(frames > 1, `the ring turns on animation frames: ${frames} asked`);
});

test("with Reduce motion the ring asks for no animation frame and rests on eight even dashes", async () => {
  reduce = true;
  frames = 0;
  arcs.length = 0;
  const { tab } = await opened("WEB-1", [issue("WEB-1", { status: "in-progress" })], { feedOf: quietFeedWith([assignee("a1", "claude-code", null)]), live: [live("thr_a1", "active")] });
  assert.ok(chips(tab())[0]?.querySelector("canvas.rmi-assignee-ring"), "it still shows the agent at work");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(frames, 0);
  const round = (n: number) => Math.round(n * 100) / 100;
  assert.deepEqual(
    arcs.map(({ from, to }) => [round(from), round(to)]),
    Array.from({ length: 8 }, (_, i) => [round(45 * i - 10.95), round(45 * i + 10.95)]),
  );
});

test("an issue started from a Jira ticket has a Jira badge between Pull request and the assignees, its ticket's link opening in a new tab; one without has none", async () => {
  const jira = jiraTicketSchema.parse({ key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" });
  const { tab } = await opened("BBP-76", [{ ...BBP_76, jira }], { feedOf: feedWith(BBP_76_AGENTS) });
  assert.deepEqual(names(tab()).slice(0, 3), ["Status: Done", "Pull request 246, merged, CI passing", "Jira ABC-1234, opens in a new tab"]);
  const link = head(tab()).getByRole("link", { name: "Jira ABC-1234, opens in a new tab" });
  assert.deepEqual(
    ["href", "target", "rel", "class", "title"].map((name) => link.getAttribute(name)),
    ["https://acme.atlassian.net/browse/ABC-1234", "_blank", "noreferrer", "rmi-jira", null],
  );
  assert.equal(link.textContent, "ABC-1234", "the mark is hidden; the key is its words");
  cleanup();

  const { tab: plain } = await opened("BBP-76", [BBP_76], { feedOf: feedWith(BBP_76_AGENTS) });
  assert.equal(names(plain()).length, 4);
  assert.equal(plain().getByRole("banner").querySelector(".rmi-jira"), null);
});

const tick = (ms: number) => act(() => mock.timers.tick(ms));

test("each badge names its property in a tip: at once on keyboard focus, and after 400ms on hover", async () => {
  const jira = jiraTicketSchema.parse({ key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" });
  const agents = [assignee("a2", "claude-code", null), assignee("a1", "codex", 1_000)];
  const { tab } = await opened("BBP-76", [{ ...BBP_76, status: "in-review", pr: { ...PR, state: "open" }, jira }], { feedOf: quietFeedWith(agents) });
  const tips: (string | null)[] = [];
  for (const badge of badges(tab())) {
    if (!(badge instanceof HTMLElement)) assert.fail("a badge that can't take focus");
    act(() => badge.focus());
    assert.ok(document.activeElement === badge, `${badge.getAttribute("aria-label")} is a tab stop`);
    tips.push(tipOf(badge));
    act(() => badge.blur());
  }
  assert.deepEqual(tips, ["StatusIn review", "Pull request246 · open · CI passing", "JiraABC-1234 · opens in a new tab", "Assigneea2 · Claude Code", "Earlier assigneea1 · Codex"]);
  mock.timers.enable({ apis: ["setTimeout"] });
  tick(600);

  const pr = badges(tab())[1] ?? assert.fail("no PR badge");
  assert.equal(pr.getAttribute("title"), null, "no native tooltip beside the tip");
  fireEvent.pointerEnter(pr.parentElement ?? assert.fail("no tip anchor"));
  tick(399);
  assert.equal(tipOf(pr), null, "not before 400ms");
  tick(1);
  assert.equal(tipOf(pr), "Pull request246 · open · CI passing", "at 400ms exactly");
  fireEvent.pointerLeave(pr.parentElement ?? assert.fail("no tip anchor"));
  tick(150);
  assert.equal(tipOf(pr), null, "it goes once the pointer leaves");
});

const anchorOf = (badge: Element | undefined) => badge?.parentElement ?? assert.fail("no tip anchor");
const shownTip = () => document.querySelector(".rmi-tip")?.textContent ?? null;

test("moving the pointer from badge to badge waits 400ms for each tip, and a hovered badge's tip shows over a focused one's until the pointer leaves", async () => {
  const jira = jiraTicketSchema.parse({ key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" });
  const { tab } = await opened("BBP-76", [{ ...BBP_76, status: "in-review", pr: { ...PR, state: "open" }, jira }], { feedOf: quietFeedWith([]) });
  const [status, pr, jiraBadge] = badges(tab());
  mock.timers.enable({ apis: ["setTimeout"] });
  fireEvent.pointerEnter(anchorOf(status));
  tick(400);
  assert.equal(shownTip(), "StatusIn review");
  fireEvent.pointerLeave(anchorOf(status));
  fireEvent.pointerEnter(anchorOf(pr));
  tick(399);
  assert.equal(shownTip(), null, "the next badge's tip waits its own 400ms");
  tick(1);
  assert.equal(shownTip(), "Pull request246 · open · CI passing");
  fireEvent.pointerLeave(anchorOf(pr));
  tick(600);

  if (!(status instanceof HTMLElement)) assert.fail("a status badge that can't take focus");
  act(() => status.focus());
  assert.equal(shownTip(), "StatusIn review");
  fireEvent.pointerEnter(anchorOf(jiraBadge));
  tick(399);
  assert.equal(shownTip(), "StatusIn review");
  tick(1);
  assert.equal(shownTip(), "JiraABC-1234 · opens in a new tab", "a rested pointer outranks keyboard focus");
  fireEvent.pointerLeave(anchorOf(jiraBadge));
  assert.equal(shownTip(), "StatusIn review", "the focused badge's tip comes back");
});

type Badge = "status" | "pr" | "jira" | "a2";
type Step = [at: number, act: "focus" | "blur" | "enter" | "leave", badge: Badge];
const TIP_OF = { status: "StatusIn review", pr: "Pull request246 · open · CI passing", jira: "JiraABC-1234 · opens in a new tab", a2: "Assigneea2 · Claude Code" };
const TAB_PATHS: { path: string; steps: Step[]; shows: [at: number, tip: Badge | null][] }[] = [
  { path: "Tab out of the row from a focused badge", steps: [[0, "focus", "jira"], [0, "enter", "status"], [100, "blur", "jira"]], shows: [[399, null], [400, "status"]] },
  { path: "Tab through the last badge and out", steps: [[0, "focus", "jira"], [0, "enter", "status"], [100, "focus", "a2"], [200, "blur", "a2"]], shows: [[399, null], [400, "status"]] },
  { path: "Tab onto the hovered badge, then on and out", steps: [[0, "focus", "pr"], [0, "enter", "jira"], [100, "focus", "jira"], [200, "focus", "a2"], [300, "blur", "a2"]], shows: [[399, null], [400, "jira"]] },
  { path: "focus first, then hover", steps: [[0, "focus", "pr"], [0, "enter", "jira"]], shows: [[399, "pr"], [400, "jira"]] },
  { path: "hover first, then Tab onto another badge", steps: [[0, "enter", "status"], [100, "focus", "jira"]], shows: [[399, "jira"], [400, "status"]] },
  {
    path: "focus a badge, rest on it, then Tab on twice and leave",
    steps: [[0, "focus", "status"], [0, "enter", "status"], [500, "focus", "pr"], [600, "focus", "jira"], [700, "leave", "status"]],
    shows: [[399, "status"], [400, "status"], [500, "pr"], [600, "jira"], [700, "jira"]],
  },
  { path: "rest, Tab on, then Tab out of the row", steps: [[0, "enter", "status"], [500, "focus", "a2"], [600, "blur", "a2"]], shows: [[400, "status"], [500, "a2"], [600, "status"]] },
];

const issueWithJira = () => ({ ...BBP_76, status: "in-review" as const, pr: { ...PR, state: "open" as const }, jira: jiraTicketSchema.parse({ key: "ABC-1234", url: "https://acme.atlassian.net/browse/ABC-1234" }) });

for (const { path, steps, shows } of TAB_PATHS) {
  test(`${path}: a hovered badge's tip waits its 400ms from pointerenter, and the newer of resting and focus wins`, async () => {
    const { tab } = await opened("BBP-76", [issueWithJira()], { feedOf: quietFeedWith([assignee("a2", "claude-code", null)]) });
    const [status, pr, jira, a2] = badges(tab());
    const named = { status, pr, jira, a2 };
    mock.timers.enable({ apis: ["setTimeout"] });
    const events = [...steps.map(([at, act, badge]) => ({ at, run: () => perform(act, named[badge]) })), ...shows.map(([at, tip]) => ({ at, run: () => assert.equal(shownTip(), tip === null ? null : TIP_OF[tip], `at ${at}ms`) }))];
    let now = 0;
    for (const { at, run } of events.sort((x, y) => x.at - y.at)) {
      tick(at - now);
      now = at;
      run();
    }
  });
}

function perform(action: Step[1], badge: Element | undefined): void {
  if (!(badge instanceof HTMLElement)) assert.fail("a badge that can't take focus");
  if (action === "enter") fireEvent.pointerEnter(anchorOf(badge));
  else if (action === "leave") fireEvent.pointerLeave(anchorOf(badge));
  else act(() => (action === "focus" ? badge.focus() : badge.blur()));
}
