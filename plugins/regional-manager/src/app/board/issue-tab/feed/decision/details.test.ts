import "../../../../test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { createPortal } from "react-dom";
import { COORDINATOR } from "../../test-tab.ts";
import { openQuestion, press, watchFocusDrops, type GivenOption } from "./test-question.ts";

// A question's options with details, and its context. A press on an option with details, or its
// number, selects it and opens its details under it, as Markdown, with Answer at their foot; Enter
// on the selected row answers it and Esc closes it; an option without details answers at one press.
// Answered, the chosen row keeps its ✓, and a row with details opens them again from its chevron.
// The context shows as Markdown between the question and its options, folded past eight lines.

afterEach(() => {
  cleanup();
  localStorage.clear();
  restoreMarkdown?.();
});

let restoreMarkdown: (() => void) | null = null;

/**
 * bb's Markdown for the rest of a test, as it draws a diagram: in place of the test runtime's, its
 * source as text with a Copy button in the details, as a diagram's card has, and a viewer opened from
 * it, a Zoom out button that bb renders in a portal on the page, outside the card.
 */
function withDiagramViewer(): void {
  const host = globalThis as { __bbPluginRuntime?: { pluginSdkApp: object } };
  const runtime = host.__bbPluginRuntime ?? assert.fail("no plugin runtime");
  const Markdown = ({ content }: { content: string }) =>
    createElement("div", { "data-testid": "bb-markdown" }, content, createElement("button", { type: "button" }, "Copy Mermaid source"), createPortal(createElement("button", { type: "button" }, "Zoom out"), document.body));
  const own = runtime.pluginSdkApp;
  runtime.pluginSdkApp = { ...own, Markdown };
  restoreMarkdown = () => {
    runtime.pluginSdkApp = own;
    restoreMarkdown = null;
  };
}

const THREE = "Three tries, then give up.\n\n| Retries | Waits |\n| --- | --- |\n| Three | 2 s, 4 s |";
const FIVE = "Five tries, backing off to **30 s**.";
const DETAILED: GivenOption[] = [{ label: "Three", details: THREE }, { label: "Five", details: FIVE }, "Seven"];

const answer = (text: string) => ({ coordinatorId: COORDINATOR.id, decisionId: "d9", answer: text });

/** The part an option's row opens: its details. */
function detailsOf(row: HTMLElement): HTMLElement {
  const id = row.getAttribute("aria-controls") ?? assert.fail(`${row.textContent} opens nothing`);
  return document.getElementById(id) ?? assert.fail(`no part ${id}`);
}

/** Whether a row's details show: the row says so, and they can be reached. */
const shows = (row: HTMLElement): boolean => {
  const expanded = row.getAttribute("aria-expanded") === "true";
  assert.equal(detailsOf(row).hasAttribute("inert"), !expanded, "shut details are inert, open ones aren't");
  return expanded;
};

/** The Markdown handed to bb's renderer in `part`, as the test runtime shows it: its source. */
const markdownIn = (part: HTMLElement) => within(part).getByTestId("bb-markdown").textContent;

const answerIn = (row: HTMLElement) => within(detailsOf(row)).getByRole("button", { name: "Answer" });

test("a press on an option with details selects it and shows them under it, a table drawn as one, with Answer at their foot; Answer sends that option", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  const [three, five] = rows();
  assert.ok(three !== undefined && five !== undefined);
  assert.deepEqual([shows(three), shows(five)], [false, false]);
  fireEvent.click(three);
  assert.deepEqual([shows(three), shows(five)], [true, false]);
  assert.equal(markdownIn(detailsOf(three)), THREE, "its details, whole, handed to bb's Markdown, which draws the table");
  assert.deepEqual(answers, [], "selecting answers nothing");

  fireEvent.click(answerIn(three));
  await waitFor(() => assert.deepEqual(answers, [answer("Three")]));
});

test("a press on another option with details moves the selection to it, and a press on the selected one closes it", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  const [three, five] = rows();
  assert.ok(three !== undefined && five !== undefined);
  fireEvent.click(three);
  fireEvent.click(five);
  assert.deepEqual([shows(three), shows(five)], [false, true]);
  assert.equal(markdownIn(detailsOf(five)), FIVE);
  fireEvent.click(five);
  assert.deepEqual([shows(three), shows(five)], [false, false]);
  assert.deepEqual(answers, []);
});

test("an option without details answers at one press, as before, and opens nothing", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  const seven = rows()[2] ?? assert.fail("no option 3");
  assert.equal(seven.hasAttribute("aria-expanded"), false);
  fireEvent.click(seven);
  await waitFor(() => assert.deepEqual(answers, [answer("Seven")]));
});

test("an option's number selects it and takes focus to its row, a second press keeping it open; Enter on the selected row answers it", async () => {
  const { card, rows, answers } = await openQuestion({ options: DETAILED });
  const five = rows()[1] ?? assert.fail("no option 2");
  card().focus();
  press("2");
  assert.equal(shows(five), true);
  assert.ok(document.activeElement === five, "focus is on option 2");
  press("2");
  assert.equal(shows(five), true, "the number selects; it never closes");
  assert.deepEqual(answers, []);
  press("Enter");
  await waitFor(() => assert.deepEqual(answers, [answer("Five")]));
});

test("Esc closes the open details, from their row or their Answer, and focus goes back to the row", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(three);
  three.focus();
  press("Escape");
  assert.equal(shows(three), false);
  assert.ok(document.activeElement === three, "focus is on option 1");

  fireEvent.click(three);
  answerIn(three).focus();
  press("Escape");
  assert.equal(shows(three), false);
  assert.ok(document.activeElement === three, "focus left the closing Answer for its row, never the page");
  assert.deepEqual(answers, []);
});

test("Esc closes the open details from another row too, and focus goes back to the row whose details closed", async () => {
  const { rows } = await openQuestion({ options: DETAILED });
  const [three, five] = rows();
  assert.ok(three !== undefined && five !== undefined);
  fireEvent.click(three);
  three.focus();
  press("ArrowDown");
  assert.ok(document.activeElement === five, "focus is on option 2");
  press("Escape");
  assert.equal(shows(three), false);
  assert.ok(document.activeElement === three, "focus is on option 1");
});

test("keys pressed in a diagram's viewer, which bb opens outside the card, are the viewer's: a number answers nothing and moves nothing, and Esc leaves the details open", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  withDiagramViewer();
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(three);
  const zoom = [...document.body.querySelectorAll("button")].find((button) => button.textContent === "Zoom out" && !button.closest("[inert]")) ?? assert.fail("no viewer");
  zoom.focus();
  press("3");
  press("2");
  press("Escape");
  assert.deepEqual([shows(three), rows()[1]?.getAttribute("aria-expanded")], [true, "false"], "the selection stays on option 1");
  assert.ok(document.activeElement === zoom, "focus stays in the viewer");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(answers, []);
});

test("answering by number while focus is on a control in the open details hands focus to their row as they close, never to the page", async () => {
  const { card, rows, answers, answered } = await openQuestion({ options: DETAILED });
  withDiagramViewer();
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(three);
  const copy = within(detailsOf(three)).getByRole("button", { name: "Copy Mermaid source" });
  copy.focus();
  const focus = watchFocusDrops();
  press("3");
  await waitFor(() => assert.deepEqual(answers, [answer("Seven")]));
  await answered("Seven");
  await waitFor(() => assert.ok(card().querySelector(".rmi-q-rows[data-settled]")));
  assert.equal(shows(rows()[0] ?? assert.fail("no option 1")), false);
  assert.ok(document.activeElement === rows()[0], "focus went to the row of the details that closed");
  assert.equal(focus.dropped(), false, "focus never dropped to the page");
  focus.stop();
});

test("while Answer's answer sends, its row says Sending…, nothing presses and focus stays on Answer; as it lands the ✓ settles in, the details close and the card takes focus, never the page", async () => {
  const { card, rows, answers, answered } = await openQuestion({ options: DETAILED });
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(three);
  const send = answerIn(three);
  send.focus();
  const focus = watchFocusDrops();
  fireEvent.click(send);
  await waitFor(() => assert.equal(answers.length, 1));
  assert.equal(within(three).getByRole("status").textContent, "Sending…");
  assert.equal(send.getAttribute("aria-disabled"), "true");
  assert.ok(document.activeElement === send, "focus stays on Answer");
  fireEvent.click(rows()[1] ?? assert.fail("no option 2"));
  assert.equal(rows()[1]?.getAttribute("aria-expanded"), "false", "no other option opens while it sends");
  fireEvent.click(send);
  assert.equal(answers.length, 1, "one answer at a time");

  await answered("Three");
  await waitFor(() => assert.ok(card().querySelector(".rmi-q-item[data-chosen] .rmi-result-glyph")));
  assert.ok(card().querySelector(".rmi-q-rows")?.hasAttribute("data-landed"), "the answer this card sent settles with its flourish");
  assert.equal(shows(rows()[0] ?? assert.fail("no option 1")), false, "the chosen option's details close");
  assert.ok(document.activeElement === card(), "the card takes focus");
  assert.equal(focus.dropped(), false, "focus never dropped to the page");
  focus.stop();
});

test("answered, the chosen row keeps its ✓, and each row with details opens them again from its chevron, with no Answer; a row without none", async () => {
  const { card, rows, answered } = await openQuestion({ options: DETAILED });
  await answered("Five");
  await waitFor(() => assert.ok(card().querySelector(".rmi-q-rows[data-settled]"), "the rows settle"));
  assert.equal(card().querySelector("textarea"), null, "no field for an answer");
  const [three, five, seven] = rows();
  assert.ok(three !== undefined && five !== undefined && seven !== undefined);
  assert.deepEqual(
    rows().map((row) => [row.parentElement?.hasAttribute("data-chosen"), row.querySelector(".rmi-result-glyph") !== null, row.querySelector(".rmi-disclose") !== null]),
    [
      [false, false, true],
      [true, true, true],
      [false, false, false],
    ],
    "✓ on the chosen row alone, a chevron on each with details",
  );
  assert.equal(card().querySelector(".rmi-q-rows")?.hasAttribute("data-landed"), false, "an answer read, not sent here, shows still");
  assert.equal(seven instanceof HTMLButtonElement, false, "a row without details presses nothing");

  fireEvent.click(five);
  assert.equal(shows(five), true);
  assert.equal(markdownIn(detailsOf(five)), FIVE);
  assert.equal(within(detailsOf(five)).queryByRole("button", { name: "Answer" }), null, "a settled question takes no answer");
  fireEvent.click(three);
  assert.deepEqual([shows(three), shows(five)], [true, false]);
  three.focus();
  press("Escape");
  assert.equal(shows(three), false);
});

// ------------------------------------------------------------------ context

/** Has every element in a question's context stand `height` px tall, as the browser would lay it out; returns the undo. */
function contextStands(height: number): () => void {
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest(".rmi-q-context") === null ? 0 : height;
    },
  });
  return () => Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
}

const CONTEXT = "From **reports/WEB-1.md**: deliveries fail in bursts.\n\n- One retry clears most.\n- See [the report](https://example.com/report).";

test("a question's context shows as Markdown between the question and its options", async () => {
  const { card } = await openQuestion({ context: CONTEXT });
  const question = within(card()).getByText("How many retries?");
  const context = card().querySelector<HTMLElement>(".rmi-q-context") ?? assert.fail("no context");
  const options = within(card()).getByRole("list", { name: "Options" });
  assert.ok(question.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING, "after the question");
  assert.ok(context.compareDocumentPosition(options) & Node.DOCUMENT_POSITION_FOLLOWING, "before the options");
  assert.equal(markdownIn(context), CONTEXT, "the context, whole, handed to bb's Markdown");
  assert.equal(within(card()).queryByRole("button", { name: "More" }), null, "a short context is never folded");
});

test("a context past eight lines folds behind More, which opens the rest and folds again as Less", async () => {
  const undo = contextStands(161);
  try {
    const { card } = await openQuestion({ context: CONTEXT });
    const more = within(card()).getByRole("button", { name: "More" });
    const fold = document.getElementById(more.getAttribute("aria-controls") ?? "") ?? assert.fail("More opens nothing");
    assert.equal(more.getAttribute("aria-expanded"), "false");
    assert.equal(fold.hasAttribute("data-open"), false);
    assert.ok(fold.hasAttribute("data-cut"), "its last line shown fades out");
    assert.equal(fold.hasAttribute("inert"), false, "its first lines stay readable");
    fireEvent.click(more);
    assert.equal(more.getAttribute("aria-expanded"), "true");
    assert.equal(more.textContent, "Less");
    assert.ok(fold.hasAttribute("data-open"));
    fireEvent.click(more);
    assert.equal(fold.hasAttribute("data-open"), false);

  } finally {
    undo();
  }
});

/** Lays the context out as the browser would: the fold 160px tall, the text from its top, and every element in the text ending `bottom` px below it; returns the undo. */
function textEndsAt(bottom: number): () => void {
  const rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains("rmi-unfold")) return DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 160 });
    if (this.parentElement?.classList.contains("rmi-unfold-body")) return DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 400 });
    return DOMRect.fromRect({ x: 0, y: bottom - 18, width: 400, height: this.closest(".rmi-unfold-body") === null ? 0 : 18 });
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = rect;
  };
}

test("focus reaching what a folded context hides opens it; focus on what it shows, or from a viewer bb opens outside it, leaves it folded", async () => {
  const undo = [contextStands(400)];
  try {
    const { card } = await openQuestion({ context: CONTEXT });
    withDiagramViewer();
    const more = within(card()).getByRole("button", { name: "More" });
    const fold = document.getElementById(more.getAttribute("aria-controls") ?? "") ?? assert.fail("More opens nothing");
    // why twice: the context draws again, now with bb's renderer, and is folded as before.
    fireEvent.click(more);
    fireEvent.click(more);
    const copy = within(fold).getByRole("button", { name: "Copy Mermaid source" });
    const zoom = [...document.body.querySelectorAll("button")].find((button) => button.textContent === "Zoom out") ?? assert.fail("no viewer");

    undo.push(textEndsAt(18));
    act(() => copy.focus());
    assert.equal(fold.hasAttribute("data-open"), false, "a control in the lines shown leaves the fold shut");
    act(() => zoom.focus());
    assert.equal(fold.hasAttribute("data-open"), false, "the viewer's focus is the viewer's");

    undo.pop()?.();
    undo.push(textEndsAt(240));
    act(() => more.focus());
    act(() => copy.focus());
    assert.ok(fold.hasAttribute("data-open"), "a control past the fold's edge opens it");
  } finally {
    for (const done of undo.reverse()) done();
  }
});

test("a context of eight lines or fewer shows whole, with no More", async () => {
  const undo = contextStands(160);
  try {
    const { card } = await openQuestion({ context: CONTEXT });
    assert.equal(within(card()).queryByRole("button", { name: "More" }), null);
    assert.equal(card().querySelector(".rmi-q-context [data-cut]"), null);
  } finally {
    undo();
  }
});

test("a question without context renders as before: the question, then its options", async () => {
  const { card } = await openQuestion();
  assert.equal(card().querySelector(".rmi-q-context"), null);
  const question = within(card()).getByText("How many retries?");
  assert.ok(question.nextElementSibling === within(card()).getByRole("list", { name: "Options" }), "the options follow the question");
});
