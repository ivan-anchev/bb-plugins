// Tests only: WEB-1's tab with an open question d9 in its feed, its card's rows and field as they are
// now, and a watch on focus dropping to the page. Shared by decision.test.ts and the reloaded page it
// starts (reloaded-page.ts).
import "../../../../test-browser.ts";
import assert from "node:assert/strict";
import { fireEvent, within } from "@testing-library/react";
import type { IssueFeed } from "../../../../../contract.ts";
import { decisionIdSchema, type AskedDecision, type Option, type Outcome } from "../../../../../model/decision.ts";
import { FEED, issue, opened } from "../../test-tab.ts";

const WEB_1 = [issue("WEB-1", { status: "in-progress", headline: "Round 3 running" })];
export const OPTIONS = ["Three", "Five", "Seven"];

/** An option as a test gives it: a label alone, which has no details, or the option whole. */
export type GivenOption = string | Option;

/** A question as a test asks it: its options, OPTIONS by default, and its context, none by default. */
type Asked = { options?: readonly GivenOption[]; context?: string | null };

/** d9, "How many retries?", with `options`, Three recommended when one is, settled as `outcome` (null: open). */
function asking(outcome: Outcome | null, { options = OPTIONS, context = null }: Asked): AskedDecision {
  const given = options.map((option): Option => (typeof option === "string" ? { label: option, details: null } : option));
  return {
    kind: "asked",
    id: decisionIdSchema.parse("d9"),
    question: "How many retries?",
    context,
    options: given,
    recommended: given.some(({ label }) => label === "Three") ? "Three" : null,
    at: 6_400,
    outcome,
    cap: null,
  };
}

/** FEED with d9 at its end. */
const feedWith = (decision: AskedDecision) => (): IssueFeed => ({ ...FEED, entries: [...FEED.entries, { kind: "decision", decision }] });

/** The tab open on WEB-1 with d9 open, asked as `question`, and its card, its rows and its field as they are now. */
export async function openQuestion(question: Asked = {}) {
  const mounted = await opened("WEB-1", WEB_1, { feedOf: feedWith(asking(null, question)) });
  const card = () => mounted.tab().getByRole("article", { name: "Question d9" });
  return {
    ...mounted,
    card,
    /** The option rows, in order: buttons while the question is open, and the rows a settled card draws. */
    rows: () => [...card().querySelectorAll<HTMLElement>(".rmi-q-item > .rmi-q-row:not(form)")],
    field: (): HTMLTextAreaElement => {
      const field = within(card()).getByRole("textbox");
      assert.ok(field instanceof HTMLTextAreaElement);
      return field;
    },
    /** The feed reads d9 answered with `text` in its card. */
    answered: (text: string) => mounted.refeed("WEB-1", feedWith(asking({ kind: "answered", text, source: { kind: "feed" }, at: 6_500 }, question))),
    /** The feed reads d9 settled as `outcome`. */
    settled: (outcome: Outcome) => mounted.refeed("WEB-1", feedWith(asking(outcome, question))),
  };
}

/** Presses `key` where focus is, as the browser sends it. */
export const press = (key: string) => fireEvent.keyDown(document.activeElement ?? assert.fail("nothing has focus"), { key });

/**
 * Watches focus from now on: `dropped()` is true once anything takes focus while the page itself has
 * it, which is how a card recovers focus its rows dropped, or once the page has it now.
 */
export function watchFocusDrops() {
  let dropped = false;
  const focus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    if (onPage()) dropped = true;
    focus.call(this, options);
  };
  return {
    dropped: () => dropped || onPage(),
    stop: () => {
      HTMLElement.prototype.focus = focus;
    },
  };
}

const onPage = () => document.activeElement === null || document.activeElement === document.body;
