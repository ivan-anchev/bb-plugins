import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { RootContent } from "mdast";
import { createElement, type ReactNode } from "react";
import type { IssueFeed } from "../../../../../contract.ts";
import type { Entry } from "../../../../../model/feed/entry.ts";
import type { RoundBody } from "../../../../../model/feed/round.ts";
import { bodyOf, CRITERIA, FEED, issue, opened, roundKey, SHOWS } from "../../../../testing/test-tab.ts";

// An issue's Done when: folded as its Brief is, its head a square per round summing its verdict;
// opened, each criterion whole as Markdown with a square per round, matched to the words that round
// judged, each square named and opening a popover with the rest.

afterEach(cleanup);
afterEach(() => restoreMarkdown?.());

let restoreMarkdown: (() => void) | null = null;

const WEB_1 = [issue("WEB-1", { status: "in-review", headline: "✓ Verified: Retries land" })];

/** The tab's Done when section, and ways to open it and reach its squares. */
async function doneWhenOf(feed: IssueFeed = FEED, bodies?: (key: string) => RoundBody | null) {
  const { tab } = await opened("WEB-1", WEB_1, { feedOf: () => feed, ...(bodies === undefined ? {} : { bodies }) });
  const heading = tab().getByRole("heading", { name: "Done when" });
  const section = within(heading.closest("section") ?? assert.fail("no Done when"));
  const toggle = within(heading).getByRole("button", { name: "Done when" });
  const squares = (group: string) => within(section.getByRole("group", { name: group })).getAllByRole("button");
  const names = (group: string) => squares(group).map((square) => square.getAttribute("aria-label"));
  return { section, toggle, squares, names, unfold: () => fireEvent.click(toggle) };
}

/**
 * bb's Markdown for the rest of a test, in place of the test runtime's, which shows its source as
 * text: as bb's, a `[data-markdown-preview]` box with the class it is given, its paragraphs, lists,
 * inline code, bold and links as elements. why here: what reaches bb's renderer, and only that, is
 * what the tab owns; the live capture shows bb's own.
 */
function withBbMarkdown(): void {
  const host = globalThis as { __bbPluginRuntime?: { pluginSdkApp: object } };
  const runtime = host.__bbPluginRuntime ?? assert.fail("no plugin runtime");
  const Markdown = ({ content, className }: { content: string; className?: string }) => createElement("div", { "data-markdown-preview": "", className }, ...fromMarkdown(content).children.map(element));
  const own = runtime.pluginSdkApp;
  runtime.pluginSdkApp = { ...own, Markdown };
  restoreMarkdown = () => {
    runtime.pluginSdkApp = own;
    restoreMarkdown = null;
  };
}

function element(node: RootContent, key: number = 0): ReactNode {
  const inside = (parent: { children: RootContent[] }) => parent.children.map(element);
  switch (node.type) {
    case "paragraph":
      return createElement("p", { key }, ...inside(node));
    case "text":
      return node.value;
    case "inlineCode":
      return createElement("code", { key }, node.value);
    case "strong":
      return createElement("strong", { key }, ...inside(node));
    case "emphasis":
      return createElement("em", { key }, ...inside(node));
    case "link":
      return createElement("a", { key, href: node.url }, ...inside(node));
    case "list":
      return createElement(node.ordered === true ? "ol" : "ul", { key }, ...inside(node));
    case "listItem":
      return createElement("li", { key }, ...inside(node));
    default:
      return assert.fail(`the double draws no ${node.type}`);
  }
}

/** FEED with its rounds' criteria and the issue's in `words`, as they read now and as each round judged them. */
function judging(words: readonly string[], now: readonly string[] = words): IssueFeed {
  const entries = FEED.entries.map((entry): Entry => {
    if (entry.kind !== "round" || entry.round.verdict === null) return entry;
    const criteria = entry.round.verdict.criteria.map((judged, i) => ({ ...judged, criterion: words[i] ?? assert.fail(`no words for ${i + 1}`) }));
    return { ...entry, round: { ...entry.round, verdict: { ...entry.round.verdict, criteria } } };
  });
  return { ...FEED, doneCriteria: [...now], entries };
}

test("Done when is folded by default, its head a square per round, under its number, summing its verdict: failed when any criterion failed, else passed", async () => {
  const { section, toggle, names, squares, unfold } = await doneWhenOf();
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(section.queryAllByRole("listitem").length, 0, "folded: no criterion shows");
  assert.deepEqual(names("Rounds"), ["Round 1: failed, 1 of 3 criteria passed", "Round 2: failed, 2 of 3 criteria passed", "Round 3: passed, 3 of 3 criteria passed"]);
  assert.deepEqual(squares("Rounds").map((square) => square.dataset.mark), ["fail", "fail", "pass"]);
  assert.deepEqual([...section.getByRole("group", { name: "Rounds" }).querySelectorAll(".rmi-dw-number")].map((number) => number.textContent), ["1", "2", "3"]);

  unfold();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(section.getAllByRole("listitem").length, 3);
  assert.deepEqual(names("Criterion 3 by round"), ["Round 1: failed", "Round 2: failed", "Round 3: passed"]);
  assert.ok(section.getByRole("group", { name: "Rounds" }), "opened, the head keeps its squares");
  fireEvent.click(toggle);
  assert.equal(section.queryAllByRole("listitem").length, 0, "pressed again, it folds");
});

test("opened, each criterion shows its words whole through the tab's Markdown, inline code as code and a list as a list, with no failure reason beside it", async () => {
  const long = `Retries land: ${"a failed delivery is retried with backoff, and every retry is logged with its attempt number. ".repeat(5)}`;
  const coded = "`npm test` passes, with **every** retry test listed:\n\n- `retry.test.ts`\n- `backoff.test.ts`";
  const { section, unfold } = await doneWhenOf(judging([long, coded, CRITERIA[2] ?? ""]));
  withBbMarkdown();
  unfold();
  const texts = [...(section.getAllByRole("list")[0]?.children ?? [])].map((row) => row.querySelector(".rmi-dw-text") ?? assert.fail("no text"));
  assert.equal(texts.length, 3);
  assert.ok(texts.every((text) => text.querySelector("[data-markdown-preview].rmi-markdown") !== null), "each through TabMarkdown");
  assert.equal(texts[0]?.textContent, long.trim(), "the long criterion whole, unclamped");
  assert.equal(texts[0]?.closest(".rmi-clamp"), null);
  assert.deepEqual([...(texts[1]?.querySelectorAll("code") ?? [])].map((code) => code.textContent), ["npm test", "retry.test.ts", "backoff.test.ts"]);
  assert.equal(texts[1]?.querySelectorAll("li").length, 2);
  assert.equal(texts[1]?.querySelector("strong")?.textContent, "every");
  assert.equal(section.queryByText(SHOWS.fail, { exact: false }), null, "no failure reason inline: it is the popover's");
  assert.equal(section.queryByRole("dialog"), null);
});

test("focusing a square opens its popover with the result, the round and the verifier's one line; Escape closes it wherever focus is", async () => {
  const { section, squares, unfold } = await doneWhenOf();
  unfold();
  const square = squares("Criterion 2 by round")[0] ?? assert.fail("no square");
  fireEvent.focus(square);
  const popover = section.getByRole("dialog", { name: "Criterion 2, round 1" });
  assert.equal(within(popover).getByText("Failed").tagName, "B");
  assert.ok(within(popover).getByText("Round 1"));
  assert.ok(within(popover).getByText(SHOWS.fail));
  assert.equal(square.getAttribute("aria-describedby"), popover.id);
  assert.equal(square.getAttribute("aria-expanded"), "true");
  fireEvent.keyDown(document.body, { key: "Escape" });
  assert.equal(section.queryByRole("dialog"), null, "Escape closes it");
  assert.equal(square.getAttribute("aria-describedby"), null);
});

test("hovering a square opens its popover until the pointer leaves; a press pins it through the pointer and focus leaving, and a second press or a press outside puts it away", async () => {
  const { section, squares, unfold } = await doneWhenOf();
  unfold();
  const square = squares("Criterion 3 by round")[2] ?? assert.fail("no square");
  const slot = square.parentElement ?? assert.fail("no slot");
  fireEvent.mouseEnter(slot);
  assert.ok(section.getByRole("dialog", { name: "Criterion 3, round 3" }));
  fireEvent.mouseLeave(slot);
  assert.equal(section.queryByRole("dialog"), null);

  fireEvent.mouseEnter(slot);
  fireEvent.focus(square);
  fireEvent.click(square);
  fireEvent.mouseLeave(slot);
  fireEvent.blur(square);
  assert.ok(section.getByRole("dialog", { name: "Criterion 3, round 3" }), "pinned, it stays");
  fireEvent.click(square);
  assert.equal(section.queryByRole("dialog"), null, "pressed again, it goes");

  fireEvent.click(square);
  fireEvent.pointerDown(within(section.getByRole("dialog")).getByText("Round 3"));
  assert.ok(section.queryByRole("dialog"), "a press on the popover keeps it");
  fireEvent.pointerDown(document.body);
  assert.equal(section.queryByRole("dialog"), null, "a press outside puts it away");
});

test("every square has an accessible name: each criterion's, by round, and each round's in the head", async () => {
  const { section, unfold } = await doneWhenOf();
  unfold();
  const all = section.getAllByRole("button").filter((button) => button.classList.contains("rmi-dw-square"));
  assert.equal(all.length, 3 + 3 * 3);
  assert.ok(all.every((square) => /^Round \d: /.test(square.getAttribute("aria-label") ?? "")), all.map((square) => square.getAttribute("aria-label")).join(" | "));
});

test("a popover shows the criterion's evidence from the round's body when it is four lines or fewer, and none when longer", async () => {
  const long = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join("\n");
  const bodies = (key: string): RoundBody => {
    const body = bodyOf(key.endsWith(roundKey(1)) ? 1 : 2);
    if (body.verdict?.state !== "returned") return assert.fail("not returned");
    const criteria = body.verdict.criteria.map((judged, i) => (i === 1 && key.endsWith(roundKey(2)) ? { ...judged, evidence: long } : judged));
    return { ...body, verdict: { ...body.verdict, criteria } };
  };
  const { section, squares, unfold } = await doneWhenOf(FEED, bodies);
  unfold();
  fireEvent.focus(squares("Criterion 2 by round")[0] ?? assert.fail("no square"));
  const popover = within(section.getByRole("dialog"));
  assert.equal((await popover.findByText(/^Round 1, criterion 2:/)).textContent, "Round 1, criterion 2: 1 failing: caps the backoff");
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.focus(squares("Criterion 1 by round")[1] ?? assert.fail("no square"));
  await within(section.getByRole("dialog")).findByText("Round 2, criterion 1: ok", {}, { timeout: 2_000 });
  fireEvent.keyDown(document.body, { key: "Escape" });
  // why criterion 1 first: round 2's body is read once it shows, so criterion 2's popover has it at once.
  fireEvent.focus(squares("Criterion 2 by round")[1] ?? assert.fail("no square"));
  assert.ok(within(section.getByRole("dialog")).getByText(SHOWS.pass));
  assert.equal(section.getByRole("dialog").querySelector("pre"), null, "nine lines stay in the round");
});

/** FEED with its first criterion reworded after round 1 into `reworded` (named so, as a rewording, when `named`) and `inserted` added below it. */
function editedAfterRound1(reworded: string, inserted: string, named: boolean): IssueFeed {
  const [first, tests, escape] = CRITERIA as [string, string, string];
  const feed = judging([first, tests, escape], [reworded, inserted, tests, escape]);
  // why round 1 alone on the old words: rounds 2 and 3 judged the criteria as they read now.
  const entries = feed.entries.flatMap((entry): Entry[] => {
    if (entry.kind !== "round" || entry.round.verdict === null) return [entry];
    if (entry.round.number === 1) return named ? [entry, { kind: "logged", at: 3_900, event: { kind: "reworded", was: first, now: reworded } }] : [entry];
    const [a, b, c] = entry.round.verdict.criteria;
    if (a === undefined || b === undefined || c === undefined) return assert.fail("three criteria");
    return [{ ...entry, round: { ...entry.round, verdict: { ...entry.round.verdict, criteria: [{ ...a, criterion: reworded }, { criterion: inserted, result: "pass", shows: SHOWS.pass }, b, c] } } }];
  });
  return { ...feed, entries };
}

test("a criterion the manager reworded since round 1 shows round 1's verdict as a ring on its earlier words; one inserted since shows an empty outline, however alike its words, and nothing lands on the criterion below it", async () => {
  const { section, squares, names, unfold } = await doneWhenOf(editedAfterRound1("Retries land within 60s", "Retries land with a log line each", true));
  unfold();
  assert.deepEqual(names("Criterion 1 by round"), ["Round 1: passed, on its earlier words", "Round 2: passed", "Round 3: passed"]);
  assert.deepEqual(squares("Criterion 1 by round").map((square) => [square.dataset.mark, square.dataset.earlier ?? null]), [["pass", "true"], ["pass", null], ["pass", null]]);
  assert.deepEqual(names("Criterion 2 by round"), ["Round 1: not checked against these words", "Round 2: passed", "Round 3: passed"]);
  assert.equal(squares("Criterion 2 by round")[0]?.dataset.mark, "none");
  assert.deepEqual(names("Criterion 3 by round"), ["Round 1: failed", "Round 2: passed", "Round 3: passed"], "the tests' own round-1 failure, not the one below's");

  fireEvent.focus(squares("Criterion 1 by round")[0] ?? assert.fail("no square"));
  assert.match(section.getByRole("dialog").textContent ?? "", /Judged the earlier words:Retries land$/);
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.focus(squares("Criterion 2 by round")[0] ?? assert.fail("no square"));
  assert.match(section.getByRole("dialog").textContent ?? "", /Round 1 judged no criterion with these words\./);
});

test("criteria edited with no rewording named show round 1's verdict on neither the new words nor the inserted ones", async () => {
  const { names, unfold } = await doneWhenOf(editedAfterRound1("Retries land within 60s", "Retries land with a log line each", false));
  unfold();
  assert.deepEqual([1, 2].map((n) => names(`Criterion ${n} by round`)[0]), ["Round 1: not checked against these words", "Round 1: not checked against these words"]);
});

test("a round whose check couldn't run keeps its column: couldn't check in the head, no verdict on each criterion, each popover saying why", async () => {
  const third = FEED.entries.find((entry) => entry.kind === "round" && entry.round.number === 3);
  if (third?.kind !== "round" || third.round.verdict === null) return assert.fail("no round 3");
  // why this shape: a verifier that stopped without a verdict leaves its round so (model/feed/round.ts verdictOf).
  const stopped: Entry = { ...third, round: { ...third.round, key: roundKey(4), number: 4, verdict: { ...third.round.verdict, outcome: { kind: "could-not-run" }, criteria: [] }, inFlight: false } };
  const { section, squares, names, unfold } = await doneWhenOf({ ...FEED, entries: [...FEED.entries, stopped] });
  assert.equal(names("Rounds")[3], "Round 4: couldn't check, no verdict");
  assert.equal(squares("Rounds")[3]?.dataset.mark, "unverifiable");
  fireEvent.focus(squares("Rounds")[3] ?? assert.fail("no square"));
  assert.equal(section.getByRole("dialog", { name: "Round 4" }).textContent, "Couldn't checkRound 4Its check couldn't run, so no verdict came.");
  fireEvent.keyDown(document.body, { key: "Escape" });
  unfold();
  assert.equal(names("Criterion 1 by round")[3], "Round 4: no verdict");
  assert.equal(squares("Criterion 1 by round")[3]?.dataset.mark, "none");
});

test("focus that moves to another square shows that square's popover, though a press pinned the last one and the pointer rests on it; the pin shows again once focus leaves the squares", async () => {
  const { section, squares, unfold } = await doneWhenOf();
  unfold();
  const [first, second] = squares("Criterion 2 by round");
  if (first === undefined || second === undefined) return assert.fail("no squares");
  fireEvent.mouseEnter(first.parentElement ?? assert.fail("no slot"));
  fireEvent.focus(first);
  fireEvent.click(first);
  fireEvent.blur(first);
  fireEvent.focus(second);
  assert.equal(section.getByRole("dialog").getAttribute("aria-label"), "Criterion 2, round 2");
  assert.deepEqual([first, second].map((square) => square.getAttribute("aria-expanded")), ["false", "true"]);
  fireEvent.blur(second);
  fireEvent.mouseLeave(first.parentElement ?? assert.fail("no slot"));
  assert.equal(section.getByRole("dialog").getAttribute("aria-label"), "Criterion 2, round 1", "the pin, once nothing else holds a square");
});

test("a popover opens below its strip when it fits there, and above it when the room is above, as a board row's card does", async () => {
  const { section, squares, unfold } = await doneWhenOf();
  unfold();
  const strip = section.getByRole("group", { name: "Criterion 1 by round" });
  const placed = (top: number) => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    const height = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
    // why by hand: jsdom lays nothing out; the strip sits `top` px down a 768px window, and the popover is 150px tall.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return this === strip ? DOMRect.fromRect({ x: 300, y: top, width: 40, height: 18 }) : DOMRect.fromRect({ x: 0, y: 0, width: 1024, height: 768 });
    };
    Object.defineProperty(Element.prototype, "scrollHeight", { configurable: true, get: () => 150 });
    try {
      fireEvent.focus(squares("Criterion 1 by round")[0] ?? assert.fail("no square"));
      return section.getByRole("dialog").parentElement?.dataset.side;
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
      if (height !== undefined) Object.defineProperty(Element.prototype, "scrollHeight", height);
      fireEvent.keyDown(document.body, { key: "Escape" });
      fireEvent.blur(squares("Criterion 1 by round")[0] ?? assert.fail("no square"));
    }
  };
  assert.deepEqual([placed(20), placed(700)], ["below", "above"]);
});

test("a round being verified now is a pulsing grey square in the head and on every criterion, its popover saying its verdict is still to come", async () => {
  const third = FEED.entries.find((entry) => entry.kind === "round" && entry.round.number === 3);
  if (third?.kind !== "round" || third.round.verdict === null) return assert.fail("no round 3");
  const verifying: Entry = { ...third, round: { ...third.round, key: roundKey(4), number: 4, verdict: { ...third.round.verdict, outcome: { kind: "pending" }, criteria: [] }, inFlight: true } };
  const { section, squares, names, unfold } = await doneWhenOf({ ...FEED, entries: [...FEED.entries, verifying] });
  assert.equal(names("Rounds")[3], "Round 4: being verified");
  unfold();
  assert.deepEqual(squares("Criterion 1 by round").map((square) => square.dataset.mark), ["pass", "pass", "pass", "verifying"]);
  fireEvent.focus(squares("Rounds")[3] ?? assert.fail("no square"));
  assert.equal(section.getByRole("dialog", { name: "Round 4" }).textContent, "VerifyingRound 4Its verdict is still to come.");
});

test("a head square's popover gives its round, its verdict in sum and how many of its criteria passed", async () => {
  const { section, squares } = await doneWhenOf();
  fireEvent.focus(squares("Rounds")[1] ?? assert.fail("no square"));
  assert.equal(section.getByRole("dialog", { name: "Round 2" }).textContent, "FailedRound 22 of 3 criteria passed.");
});

test("a pinned popover is placed again as the panel scrolls: it flips above its strip once the strip moves to where the room is above, and back", async () => {
  const { section, squares, unfold } = await doneWhenOf();
  unfold();
  const strip = section.getByRole("group", { name: "Criterion 1 by round" });
  const square = squares("Criterion 1 by round")[0] ?? assert.fail("no square");
  let top = 20;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  const height = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight");
  // why by hand: jsdom lays nothing out; the strip sits `top` px down a 768px window, and the popover is 150px tall.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this === strip ? DOMRect.fromRect({ x: 300, y: top, width: 40, height: 18 }) : DOMRect.fromRect({ x: 0, y: 0, width: 1024, height: 768 });
  };
  Object.defineProperty(Element.prototype, "scrollHeight", { configurable: true, get: () => 150 });
  try {
    fireEvent.focus(square);
    fireEvent.click(square);
    fireEvent.blur(square);
    const side = () => section.getByRole("dialog").parentElement?.dataset.side;
    const scrolled = (to: number) => {
      top = to;
      // why the list: the panel scrolls some element around the strip, and a scroll doesn't bubble.
      fireEvent.scroll(section.getAllByRole("list")[0] ?? assert.fail("no list"));
      return side();
    };
    assert.deepEqual([side(), scrolled(700), scrolled(40)], ["below", "above", "below"]);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = rect;
    if (height !== undefined) Object.defineProperty(Element.prototype, "scrollHeight", height);
  }
});

test("a research issue's questions fold the same way and show no squares: nothing judges them", async () => {
  const { tab } = await opened("WEB-2", [issue("WEB-2", { kind: "research", status: "in-progress", headline: "Working" })], { feedOf: () => ({ ...FEED, doneCriteria: ["Which vault?"], entries: FEED.entries.filter((entry) => entry.kind !== "round") }) });
  const toggle = within(tab().getByRole("heading", { name: "Questions" })).getByRole("button");
  fireEvent.click(toggle);
  const section = within(toggle.closest("section") ?? assert.fail("no section"));
  assert.equal(section.getByRole("listitem").textContent, "1Which vault?");
  assert.equal(section.queryAllByRole("group").length, 0);
});
