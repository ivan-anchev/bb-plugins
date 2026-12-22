import "../../../../testing/test-browser.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { createPortal } from "react-dom";
import { COORDINATOR } from "../../../../testing/test-tab.ts";
import { openQuestion, press, watchFocusDrops, type GivenOption } from "../../../../testing/test-question.ts";

// A question's options with details, and its context. A press on an option's row, or its number,
// answers with it at once, with or without details. An option with details has a chevron at its row's
// end, its own button, that opens and closes them under the row, as Markdown, and answers nothing; →
// from the row reaches it, and Esc closes the details, focus going back to their row. Answered, the
// chosen row keeps its ✓, and a row with details opens them again from its chevron. The context shows
// as Markdown between the question and its options, folded past eight lines.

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

/** The part that `opener`, an option's chevron or a settled row, opens: its details. */
function detailsOf(opener: HTMLElement): HTMLElement {
  const id = opener.getAttribute("aria-controls") ?? assert.fail(`${opener.textContent} opens nothing`);
  return document.getElementById(id) ?? assert.fail(`no part ${id}`);
}

/** Whether the details `opener` opens show: it says so, and they can be reached. */
const shows = (opener: HTMLElement): boolean => {
  const expanded = opener.getAttribute("aria-expanded") === "true";
  assert.equal(detailsOf(opener).hasAttribute("inert"), !expanded, "shut details are inert, open ones aren't");
  return expanded;
};

/** The Markdown handed to bb's renderer in `part`, as the test runtime shows it: its source. */
const markdownIn = (part: HTMLElement) => within(part).getByTestId("bb-markdown").textContent;

/** An asked option's chevron, which opens its details: named for its option, and nothing else in its item. */
const chevronOf = (row: HTMLElement): HTMLElement => within(row.closest("li") ?? assert.fail("no item")).getByRole("button", { name: `Show details for ${labelOf(row)}` });

const labelOf = (row: HTMLElement): string => row.querySelector(".rmi-q-label")?.textContent ?? assert.fail("no label");

test("a press on an option with details answers with it at once, opening nothing", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(three);
  await waitFor(() => assert.deepEqual(answers, [answer("Three")]));
  assert.equal(shows(chevronOf(three)), false, "its details stay shut");
});

test("an option's chevron opens its details under its row, a table drawn as one, and closes them, answering nothing; another's chevron moves them to it", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  const [three, five] = rows().slice(0, 2).map(chevronOf);
  assert.ok(three !== undefined && five !== undefined);
  assert.deepEqual([shows(three), shows(five)], [false, false]);
  fireEvent.click(three);
  assert.deepEqual([shows(three), shows(five)], [true, false]);
  assert.equal(markdownIn(detailsOf(three)), THREE, "its details, whole, handed to bb's Markdown, which draws the table");
  fireEvent.click(five);
  assert.deepEqual([shows(three), shows(five)], [false, true]);
  assert.equal(markdownIn(detailsOf(five)), FIVE);
  fireEvent.click(five);
  assert.deepEqual([shows(three), shows(five)], [false, false]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(answers, [], "opening details answers nothing");
});

test("an option without details has no chevron and answers at one press, as before", async () => {
  const { card, rows, answers } = await openQuestion({ options: DETAILED });
  const seven = rows()[2] ?? assert.fail("no option 3");
  assert.equal(within(seven.closest("li") ?? assert.fail("no item")).queryAllByRole("button").length, 1, "its row is its one button");
  assert.equal(within(card()).queryByRole("button", { name: /Show details for Seven/ }), null);
  fireEvent.click(seven);
  await waitFor(() => assert.deepEqual(answers, [answer("Seven")]));
});

test("an option whose details hold only an image still has a chevron, which hands the image to bb's Markdown to draw, and its row still answers at one press", async () => {
  const image = '![Status chip](/api/v1/plugins/regional-manager/http/attachment?manager=m&id=i "chip.png")';
  const { rows, answers } = await openQuestion({ options: [{ label: "Status chip", details: image }, "Revise again"] });
  const chip = rows()[0] ?? assert.fail("no option 1");
  const chevron = chevronOf(chip);
  fireEvent.click(chevron);
  assert.equal(shows(chevron), true);
  assert.equal(markdownIn(detailsOf(chevron)), image, "bb's Markdown draws it, and opens it larger on a press");
  fireEvent.click(chip);
  await waitFor(() => assert.deepEqual(answers, [answer("Status chip")]));
});

test("a question whose options are labels alone has no chevron at all, and each answers at one press", async () => {
  const { card, rows, answers } = await openQuestion();
  assert.equal(card().querySelector("[aria-expanded]"), null, "nothing in the card opens");
  fireEvent.click(rows()[1] ?? assert.fail("no option 2"));
  await waitFor(() => assert.deepEqual(answers, [answer("Five")]));
});

test("an option's number answers with it at once, details or not, focus staying where it is and nothing opening", async () => {
  const { card, answers } = await openQuestion({ options: DETAILED });
  card().focus();
  press("2");
  await waitFor(() => assert.deepEqual(answers, [answer("Five")]));
  assert.ok(document.activeElement === card(), "focus stays on the card");
  assert.equal(card().querySelector(".rmi-q-item[data-open]"), null, "no details open");
});

test("Enter or Space on a row answers with it: the row is a native button, and nothing in the card takes either key from it", async () => {
  const { rows } = await openQuestion({ options: DETAILED });
  const three = rows()[0] ?? assert.fail("no option 1");
  assert.ok(three instanceof HTMLButtonElement && three.type === "button", "a native button, which the browser presses on Enter and Space");
  assert.equal(three.hasAttribute("aria-expanded"), false, "the row opens nothing");
  three.focus();
  // why the keydown's own result: false means a handler prevented the browser's press.
  assert.deepEqual([fireEvent.keyDown(three, { key: "Enter" }), fireEvent.keyDown(three, { key: " " })], [true, true], "the browser presses the row");
});

test("→ on a row with details goes to its chevron and ← comes back; a row without stays put; the chevron is in the tab order", async () => {
  const { rows } = await openQuestion({ options: DETAILED });
  const [three, , seven] = rows();
  assert.ok(three !== undefined && seven !== undefined);
  const chevron = chevronOf(three);
  assert.equal(chevron.tabIndex, 0, "Tab reaches it");
  three.focus();
  press("ArrowRight");
  assert.ok(document.activeElement === chevron, "focus is on option 1's chevron");
  press("ArrowLeft");
  assert.ok(document.activeElement === three, "focus is back on option 1");
  seven.focus();
  press("ArrowRight");
  assert.ok(document.activeElement === seven, "option 3 has no chevron");
});

test("Esc closes the open details, from their chevron or another row, and focus goes back to the row whose details closed", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  const [three, five] = rows();
  assert.ok(three !== undefined && five !== undefined);
  const chevron = chevronOf(three);
  fireEvent.click(chevron);
  chevron.focus();
  press("Escape");
  assert.equal(shows(chevron), false);
  assert.ok(document.activeElement === three, "focus is on option 1");

  fireEvent.click(chevron);
  five.focus();
  press("Escape");
  assert.equal(shows(chevron), false);
  assert.ok(document.activeElement === three, "focus is on option 1");
  assert.deepEqual(answers, []);
});

test("Esc from a control in the open details closes them, and focus goes back to their row, never the page", async () => {
  const { rows } = await openQuestion({ options: DETAILED });
  withDiagramViewer();
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(chevronOf(three));
  within(detailsOf(chevronOf(three))).getByRole("button", { name: "Copy Mermaid source" }).focus();
  press("Escape");
  assert.equal(shows(chevronOf(three)), false);
  assert.ok(document.activeElement === three, "focus is on option 1");
});

test("keys pressed in a diagram's viewer, which bb opens outside the card, are the viewer's: a number answers nothing, and Esc leaves the details open", async () => {
  const { rows, answers } = await openQuestion({ options: DETAILED });
  withDiagramViewer();
  const chevron = chevronOf(rows()[0] ?? assert.fail("no option 1"));
  fireEvent.click(chevron);
  const zoom = [...document.body.querySelectorAll("button")].find((button) => button.textContent === "Zoom out" && !button.closest("[inert]")) ?? assert.fail("no viewer");
  zoom.focus();
  press("3");
  press("Escape");
  assert.equal(shows(chevron), true, "option 1's details stay open");
  assert.ok(document.activeElement === zoom, "focus stays in the viewer");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(answers, []);
});

test("answering by number while focus is on a control in the open details hands focus to their row as they close, never to the page", async () => {
  const { card, rows, answers, answered } = await openQuestion({ options: DETAILED });
  withDiagramViewer();
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(chevronOf(three));
  within(detailsOf(chevronOf(three))).getByRole("button", { name: "Copy Mermaid source" }).focus();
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

test("while a row's answer sends, it says Sending…, nothing answers again and focus stays on it; as it lands the ✓ settles in, its open details close and the card takes focus, never the page", async () => {
  const { card, rows, answers, answered } = await openQuestion({ options: DETAILED });
  const three = rows()[0] ?? assert.fail("no option 1");
  fireEvent.click(chevronOf(three));
  three.focus();
  const focus = watchFocusDrops();
  fireEvent.click(three);
  await waitFor(() => assert.equal(answers.length, 1));
  assert.equal(within(three).getByRole("status").textContent, "Sending…");
  assert.equal(three.getAttribute("aria-disabled"), "true");
  assert.ok(document.activeElement === three, "focus stays on the row");
  fireEvent.click(three);
  fireEvent.click(rows()[1] ?? assert.fail("no option 2"));
  assert.equal(answers.length, 1, "one answer at a time");

  await answered("Three");
  await waitFor(() => assert.ok(card().querySelector(".rmi-q-item[data-chosen] .rmi-result-glyph")));
  assert.ok(card().querySelector(".rmi-q-rows")?.hasAttribute("data-landed"), "the answer this card sent settles with its flourish");
  assert.equal(shows(rows()[0] ?? assert.fail("no option 1")), false, "the chosen option's details close");
  assert.ok(document.activeElement === card(), "the card takes focus");
  assert.equal(focus.dropped(), false, "focus never dropped to the page");
  focus.stop();
});

test("answered, the chosen row keeps its ✓, and each row with details opens them again from its chevron; a row without none", async () => {
  const { card, rows, answered } = await openQuestion({ options: DETAILED });
  await answered("Five");
  await waitFor(() => assert.ok(card().querySelector(".rmi-q-rows[data-settled]"), "the rows settle"));
  assert.equal(card().querySelector("textarea"), null, "no field for an answer");
  assert.equal(card().querySelector(".rmi-q-chevron"), null, "no separate chevron: a settled row answers nothing, so it opens its own details");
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
