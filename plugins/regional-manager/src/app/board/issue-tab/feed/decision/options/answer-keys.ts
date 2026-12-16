// The keys a question's card takes while focus is in it (decision-card.tsx). Esc closes the option
// whose details are open, wherever focus is in the card, and focus goes back to its row. While the
// question takes an answer, 1–N answer with that option at once, focus staying where it is, and N+1
// goes to the field for the user's own words; ↑/↓ move between the rows, → from an option's row goes
// to its chevron, which opens its details (option-item.tsx), and ← comes back. The field keeps the
// keys typed into it, but ↑ at its start goes back up to the options.
import type { KeyboardEvent } from "react";

export function pressQuestionKey(event: KeyboardEvent<HTMLElement>): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // why: React brings a portal's keys here too, as a diagram's viewer opened from an option's
  // details; they are that dialog's, never the card's.
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
  const handled = event.key === "Escape" ? closeOpenOption(event.currentTarget) : reach(event);
  if (!handled) return;
  event.preventDefault();
  // why: bb's own shortcuts must not take a key that answered the question or closed its details.
  event.stopPropagation();
}

/**
 * Closes the option whose details are open, by what opens them (its chevron, or a settled row),
 * focus first going back to its row, as nothing in them stays reachable; whether one was open.
 */
function closeOpenOption(card: HTMLElement): boolean {
  const item = card.querySelector(".rmi-q-item[data-open]");
  const toggle = item?.querySelector<HTMLButtonElement>(":scope > [aria-expanded]");
  const row = item?.querySelector<HTMLElement>(":scope > .rmi-q-row");
  if (toggle == null || row == null) return false;
  row.focus();
  toggle.click();
  return true;
}

/** Answers with the option a number names, or moves to what an arrow or N+1 reaches, if anything; whether one did. */
function reach(event: KeyboardEvent<HTMLElement>): boolean {
  const target = targetOf(event);
  if (target === undefined) return false;
  if (/^[1-9]$/.test(event.key) && target instanceof HTMLButtonElement) target.click();
  else target.focus();
  return true;
}

/** What a key reaches from where focus is now, if anything: a row, the field, or an option's chevron. */
function targetOf(event: KeyboardEvent<HTMLElement>): HTMLElement | undefined {
  // why by their shortcut: every asked row, and nothing else in the card, names the key that reaches it.
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[aria-keyshortcuts]")];
  const field = event.target instanceof HTMLTextAreaElement ? event.target : null;
  // why by the whole item: focus on an option's chevron or in its details, or on the last row's Send, is on that row too.
  const at = rows.findIndex((row) => itemOf(row).contains(document.activeElement));
  if (field === null && /^[1-9]$/.test(event.key)) return rows[Number(event.key) - 1];
  if (field === null && event.key === "ArrowDown") return rows[at + 1];
  if (event.key === "ArrowUp" && (field === null || caretAtStart(field)) && at > 0) return rows[at - 1];
  const row = rows[at];
  if (row === undefined || field !== null) return undefined;
  if (event.key === "ArrowRight" && event.target === row) return chevronOf(row);
  if (event.key === "ArrowLeft" && event.target === chevronOf(row)) return row;
  return undefined;
}

/** The item a row's shortcut element sits in: its row, an option's chevron, and its details under it. */
const itemOf = (keyed: HTMLElement): Element => keyed.closest(".rmi-q-item") ?? keyed;

/** An asked option's chevron, which opens its details; undefined when it has none. */
const chevronOf = (row: HTMLElement): HTMLElement | undefined => itemOf(row).querySelector<HTMLElement>(":scope > .rmi-q-chevron") ?? undefined;

const caretAtStart = (field: HTMLTextAreaElement): boolean => field.selectionStart === 0 && field.selectionEnd === 0;
