import "./test-browser.ts";
import assert from "node:assert/strict";
import { fireEvent, within } from "@testing-library/react";
import type { IssueFeed } from "../../contract.ts";
import { decisionIdSchema, type AskedDecision, type Option, type Outcome } from "../../model/decision.ts";
import { FEED, issue, opened } from "./test-tab.ts";

const WEB_1 = [issue("WEB-1", { status: "in-progress", headline: "Round 3 running" })];
export const OPTIONS = ["Three", "Five", "Seven"];

export type GivenOption = string | Option;

type Asked = { options?: readonly GivenOption[]; context?: string | null };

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
    askedBy: null,
  };
}

const feedWith = (decision: AskedDecision) => (): IssueFeed => ({ ...FEED, entries: [...FEED.entries, { kind: "decision", decision }] });

export async function openQuestion(question: Asked = {}) {
  const mounted = await opened("WEB-1", WEB_1, { feedOf: feedWith(asking(null, question)) });
  const card = () => mounted.tab().getByRole("article", { name: "Question d9" });
  return {
    ...mounted,
    card,
    rows: () => [...card().querySelectorAll<HTMLElement>(".rmi-q-item > .rmi-q-row:not(form)")],
    field: (): HTMLTextAreaElement => {
      const field = within(card()).getByRole("textbox");
      assert.ok(field instanceof HTMLTextAreaElement);
      return field;
    },
    answered: (text: string) => mounted.refeed("WEB-1", feedWith(asking({ kind: "answered", text, source: { kind: "feed" }, at: 6_500 }, question))),
    settled: (outcome: Outcome) => mounted.refeed("WEB-1", feedWith(asking(outcome, question))),
  };
}

export const press = (key: string) => fireEvent.keyDown(document.activeElement ?? assert.fail("nothing has focus"), { key });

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
