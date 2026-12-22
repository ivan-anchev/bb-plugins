import type { KeyboardEvent } from "react";

export function pressQuestionKey(event: KeyboardEvent<HTMLElement>): void {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
  const handled = event.key === "Escape" ? closeOpenOption(event.currentTarget) : reach(event);
  if (!handled) return;
  event.preventDefault();
  event.stopPropagation();
}

function closeOpenOption(card: HTMLElement): boolean {
  const item = card.querySelector(".rmi-q-item[data-open]");
  const toggle = item?.querySelector<HTMLButtonElement>(":scope > [aria-expanded]");
  const row = item?.querySelector<HTMLElement>(":scope > .rmi-q-row");
  if (toggle == null || row == null) return false;
  row.focus();
  toggle.click();
  return true;
}

function reach(event: KeyboardEvent<HTMLElement>): boolean {
  const target = targetOf(event);
  if (target === undefined) return false;
  if (/^[1-9]$/.test(event.key) && target instanceof HTMLButtonElement) target.click();
  else target.focus();
  return true;
}

function targetOf(event: KeyboardEvent<HTMLElement>): HTMLElement | undefined {
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[aria-keyshortcuts]")];
  const field = event.target instanceof HTMLTextAreaElement ? event.target : null;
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

const itemOf = (keyed: HTMLElement): Element => keyed.closest(".rmi-q-item") ?? keyed;

const chevronOf = (row: HTMLElement): HTMLElement | undefined => itemOf(row).querySelector<HTMLElement>(":scope > .rmi-q-chevron") ?? undefined;

const caretAtStart = (field: HTMLTextAreaElement): boolean => field.selectionStart === 0 && field.selectionEnd === 0;
