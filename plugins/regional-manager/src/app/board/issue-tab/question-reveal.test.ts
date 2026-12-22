import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { coordinatorContract, type IssueRow } from "../../../contract.ts";
import { decisionIdSchema, type Decision, type Outcome } from "../../../model/decision.ts";
import { PROJECT, sidebarThread } from "../../test-sidebar.ts";
import { agent, COORDINATOR, FEED, id, issue, MANAGER_NAME, opened } from "../../testing/test-tab.ts";

// Pressing an issue's row under Needs you on the Board opens the issue's tab at the question it waits
// on: the card scrolled to the middle of the tab, by the tab's own page alone, ringed, focus on its
// first option. FEED's open question is d2, "Ship #219 to everyone now?", on WEB-1.

const { Board } = await import("../board.tsx");

// A browser's scrolling, which jsdom lacks, on a fixed layout: the tab's page is PAGE high, its top
// TOP down the window; d2's card is CARD high, AT down the page. why scrollIntoView scrolls every
// ancestor: a browser does, each one that clips taking what the one inside couldn't, bb's own
// overflow-hidden panel too (BBP-224).
const TOP = 40;
const PAGE = 600;
const AT = 1_000;
const CARD = 200;
const isCard = (element: Element) => element.getAttribute("aria-label") === "Question d2";
const isPage = (element: Element) => element.querySelector('[aria-label="Question d2"]') !== null && element.matches("[data-rmi-tab-page]");
const box = (top: number, height: number) => DOMRect.fromRect({ x: 0, y: top, width: 400, height });
const pageOf = (card: Element) => card.closest("[data-rmi-tab-page]") ?? assert.fail("the card is on no tab page");
Element.prototype.scrollIntoView = function (this: Element) {
  for (let at = this.parentElement; at !== null; at = at.parentElement) at.scrollTop += 1;
};
Element.prototype.getBoundingClientRect = function (this: Element) {
  if (isCard(this)) return box(TOP + AT - pageOf(this).scrollTop, CARD);
  return isPage(this) ? box(TOP, PAGE) : box(0, 0);
};
Object.defineProperty(Element.prototype, "clientHeight", {
  configurable: true,
  get(this: Element) {
    return isPage(this) ? PAGE : 0;
  },
});

/** Every element scrolled from its top, with how far, the document's own included. */
const scrolled = () => [...document.querySelectorAll("*")].filter((element) => element.scrollTop !== 0).map((element) => ({ page: element.matches("[data-rmi-tab-page]"), scrollTop: element.scrollTop }));

afterEach(cleanup);

const ASKING = "Ship #219 to everyone now?";
const D2: Decision = { id: decisionIdSchema.parse("d2"), issueId: id("WEB-1"), question: ASKING, context: null, details: null, options: [{ label: "Ship now", details: null }, { label: "Wait a day", details: null }], recommended: null, askedAt: 6_300, outcome: null, cap: null };
const WEB_1 = issue("WEB-1", { status: "in-progress", needsYou: ASKING, headline: "Round 3 running", agent: agent("a2") });
const BLOCKED = "Blocked: Needs a staging key";

/** The Board in COORDINATOR's thread, its board read answering `issues` and `decisions`. */
async function board(issues: readonly IssueRow[], decisions: readonly Decision[]) {
  const view = renderSlot({ component: Board }, { coordinatorId: COORDINATOR.id }, {
    experimental_rpcContract: coordinatorContract,
    experimental_panel: { openTab: () => true },
    sidebarThreads: { status: "ready", threads: [sidebarThread(COORDINATOR.threadId, MANAGER_NAME)], projects: [PROJECT] },
    rpc: {
      board: () => ({ verify: true, ownEdits: null, prUnavailable: null, decisions, issues }),
      settings: () => ({ compactAt: null, modelContextWindow: null, showEmptyStatuses: false }),
      coordinators: () => ({ coordinators: [COORDINATOR], notStarted: [] }),
      setVerify: () => ({}),
    },
  });
  const row = await within(await view.findByRole("region", { name: /^Needs you/ })).findByRole("button", { name: /^WEB-1:/ });
  return { view, press: () => fireEvent.click(row) };
}

/** Where focus is: the label of the question card it is in and the key of the row it is on; nulls outside a card. */
function focusIn() {
  const active = document.activeElement;
  return { card: active?.closest(".rmi-decision")?.getAttribute("aria-label") ?? null, row: active?.getAttribute("aria-keyshortcuts") ?? null };
}

test("pressing an issue's row under Needs you opens its tab at its waiting question: in the middle of the tab, scrolled by its page alone, ringed, focus on its first option, whose number answers", async () => {
  const pressed = await board([WEB_1], [D2]);
  pressed.press();
  assert.deepEqual(
    pressed.view.experimental_panelCalls.map((call) => (call.method === "openTab" ? call.options.params : call.method)),
    [{ issueId: "WEB-1" }],
    "the tab's params name the issue alone, so the issue keeps one tab",
  );

  const tab = await opened("WEB-1", [WEB_1]);
  await waitFor(() => assert.deepEqual(focusIn(), { card: "Question d2", row: "1" }));
  assert.equal(document.activeElement?.textContent, "1Ship now");
  assert.deepEqual(scrolled(), [{ page: true, scrollTop: AT + CARD / 2 - PAGE / 2 }], "the card's middle at the page's, and nothing but the page scrolled");
  assert.ok(tab.tab().getByRole("article", { name: "Question d2" }).hasAttribute("data-revealed"), "ringed");

  fireEvent.keyDown(document.activeElement ?? assert.fail("no focus"), { key: "2" });
  await waitFor(() => assert.deepEqual(tab.answers, [{ coordinatorId: COORDINATOR.id, decisionId: "d2", answer: "Wait a day" }]));
});

test("a tab open already shows its question when its row is pressed, and shows Activity whole if Rounds was hiding it", async () => {
  const tab = await opened("WEB-1", [WEB_1]);
  fireEvent.click(tab.tab().getByRole("button", { name: "Rounds" }));
  assert.equal(tab.tab().queryByRole("article", { name: "Question d2" }), null);
  assert.deepEqual(focusIn(), { card: null, row: null }, "opening the tab alone moves no focus");

  (await board([WEB_1], [D2])).press();
  await waitFor(() => assert.deepEqual(focusIn(), { card: "Question d2", row: "1" }));
  assert.deepEqual(scrolled(), [{ page: true, scrollTop: AT + CARD / 2 - PAGE / 2 }], "the card's middle at the page's, and nothing but the page scrolled");
  assert.equal(tab.tab().getByRole("button", { name: "All" }).getAttribute("aria-pressed"), "true");
});

test("a row under Needs you that no question waits on opens its tab as any row does, and a later opening reveals nothing either", async () => {
  const blocked = { ...WEB_1, needsYou: BLOCKED, headline: BLOCKED };
  (await board([blocked], [])).press();
  await opened("WEB-1", [blocked]);
  assert.deepEqual([focusIn(), scrolled()], [{ card: null, row: null }, []]);
});

test("a question answered before its tab opens is taken as shown: the tab opens on nothing, and opening it again moves no focus", async () => {
  (await board([WEB_1], [D2])).press();
  const outcome: Outcome = { kind: "answered", text: "Ship now", source: { kind: "feed" }, at: 7_000 };
  const answered = { ...FEED, entries: FEED.entries.map((entry) => (entry.kind === "decision" && entry.decision.kind === "asked" && entry.decision.id === "d2" ? { ...entry, decision: { ...entry.decision, outcome } } : entry)) };
  await opened("WEB-1", [WEB_1], { feedOf: () => answered });
  cleanup();

  await opened("WEB-1", [WEB_1]);
  assert.deepEqual([focusIn(), scrolled()], [{ card: null, row: null }, []], "the request went with the first opening");
});
