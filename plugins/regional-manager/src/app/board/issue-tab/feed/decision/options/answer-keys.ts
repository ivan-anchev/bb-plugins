// The keys a question's card takes while focus is in it (decision-card.tsx). Esc closes the option
// whose details are open, wherever focus is in the card, and focus goes back to its row. While the
// question takes an answer, 1–N reach that option's row: one with details takes focus and opens
// them (option-item.tsx answers from there with Enter or Answer); one without answers at once, focus
// staying where it is. N+1 goes to the field for the user's own words, and ↑/↓ move between the
// rows. The field keeps the keys typed into it, but ↑ at its start goes back up to the options.
import type { KeyboardEvent } from "react";

export function pressQuestionKey(event: KeyboardEvent<HTMLElement>): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  // why: React brings a portal's keys here too, as a diagram's viewer opened from an option's
  // details; they are that dialog's, never the card's.
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
  const handled = event.key === "Escape" ? closeOpenOption(event.currentTarget) : reachRow(event);
  if (!handled) return;
  event.preventDefault();
  // why: bb's own shortcuts must not take a key that answered the question or closed its details.
  event.stopPropagation();
}

/** Closes the option whose details are open, focus first going back to its row, as nothing in them stays reachable; whether one was open. */
function closeOpenOption(card: HTMLElement): boolean {
  const row = card.querySelector<HTMLButtonElement>(".rmi-q-item[data-open] > button.rmi-q-row");
  if (row === null) return false;
  row.focus();
  row.click();
  return true;
}

/** Moves to the row a number or arrow key reaches, if any; whether one did. */
function reachRow(event: KeyboardEvent<HTMLElement>): boolean {
  // why by their shortcut: every asked row, and nothing else in the card, names the key that reaches it.
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[aria-keyshortcuts]")];
  const row = rowFor(event, rows);
  if (row === undefined) return false;
  if (/^[1-9]$/.test(event.key) && row instanceof HTMLButtonElement) pressByNumber(row);
  else row.focus();
  return true;
}

/** The row a key reaches from where focus is now, if any. */
function rowFor(event: KeyboardEvent<HTMLElement>, rows: readonly HTMLElement[]): HTMLElement | undefined {
  const field = event.target instanceof HTMLTextAreaElement ? event.target : null;
  // why by the whole item: focus on an open option's Answer, or on the last row's Send, is on that row too.
  const at = rows.findIndex((row) => itemOf(row).contains(document.activeElement));
  if (field === null && /^[1-9]$/.test(event.key)) return rows[Number(event.key) - 1];
  if (field === null && event.key === "ArrowDown") return rows[at + 1];
  if (event.key === "ArrowUp" && (field === null || caretAtStart(field)) && at > 0) return rows[at - 1];
  return undefined;
}

/** An option's row reached by its number: with details (it names what it opens), it takes focus and opens them, staying open if it is; without, it answers. */
function pressByNumber(row: HTMLButtonElement): void {
  if (!row.hasAttribute("aria-expanded")) return row.click();
  row.focus();
  if (row.getAttribute("aria-expanded") === "false") row.click();
}

/** The item a row's shortcut element sits in: its row, and an option's details under it. */
const itemOf = (keyed: HTMLElement): Element => keyed.closest(".rmi-q-item") ?? keyed;

const caretAtStart = (field: HTMLTextAreaElement): boolean => field.selectionStart === 0 && field.selectionEnd === 0;
