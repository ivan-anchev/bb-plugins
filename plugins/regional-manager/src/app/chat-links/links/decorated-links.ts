import { useEffect, useState } from "react";
import type { IssueLink } from "../../../model/issue/link/issue-link.ts";
import { focusKept } from "./kept-focus.ts";
import { LINKS, useIssueLinkAt, type FoundLink } from "./link-at.ts";

export type DecoratedLink = { key: number; link: IssueLink; slot: HTMLElement };

export function useDecoratedLinks(): readonly DecoratedLink[] {
  const [links, setLinks] = useState<readonly DecoratedLink[]>([]);
  const linkAt = useIssueLinkAt();
  useEffect(() => {
    let next = 0;
    const slots = new Set<HTMLElement>();
    const own = ownWrites();
    const focus = focusKept(linkAt);
    const scan = () => {
      focus.restore();
      removeStale(linkAt, own);
      const fresh = undecorated(linkAt).map(({ anchor, link }) => ({ key: next++, link, slot: decorate(anchor, own) }));
      const gone = [...slots].filter((slot) => !slot.isConnected);
      if (fresh.length === 0 && gone.length === 0) return;
      for (const slot of gone) slots.delete(slot);
      for (const { slot } of fresh) slots.add(slot);
      setLinks((current) => [...current.filter(({ slot }) => slot.isConnected), ...fresh]);
    };
    let frame: number | null = null;
    const schedule = (records: MutationRecord[]) => {
      if (frame !== null || records.every(own.made)) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        scan();
      });
    };
    scan();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    return () => {
      observer.disconnect();
      focus.stop();
      if (frame !== null) cancelAnimationFrame(frame);
      for (const slot of document.querySelectorAll(`.${SLOT}`)) slot.remove();
    };
  }, [linkAt]);
  return links;
}

const SLOT = "rmi-issue-glyph";

function ownWrites() {
  const added = new WeakSet<Node>();
  const removed = new WeakSet<Node>();
  return {
    added: (slot: Node) => void added.add(slot),
    removed: (slot: Node) => void removed.add(slot),
    made: ({ target, addedNodes, removedNodes }: MutationRecord): boolean =>
      inSlot(target) || (addedNodes.length + removedNodes.length > 0 && [...addedNodes].every((node) => added.has(node)) && [...removedNodes].every((node) => removed.has(node))),
  };
}

type OwnWrites = ReturnType<typeof ownWrites>;

function inSlot(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return element !== null && element.closest(`.${SLOT}`) !== null;
}

function undecorated(linkAt: (target: Element) => FoundLink | null): FoundLink[] {
  return [...document.querySelectorAll(LINKS)].flatMap((anchor) => {
    const found = linkAt(anchor);
    return found === null || slotOf(found.anchor)?.dataset.href === found.anchor.getAttribute("href") ? [] : [found];
  });
}

function removeStale(linkAt: (target: Element) => FoundLink | null, own: OwnWrites): void {
  for (const slot of document.querySelectorAll<HTMLElement>(`.${SLOT}`)) {
    const anchor = slot.parentElement;
    if (anchor === null || linkAt(anchor) === null || anchor.getAttribute("href") !== slot.dataset.href) remove(slot, own);
  }
}

function remove(slot: HTMLElement, own: OwnWrites): void {
  own.removed(slot);
  slot.remove();
}

function decorate(anchor: HTMLAnchorElement, own: OwnWrites): HTMLElement {
  const old = slotOf(anchor);
  if (old !== null) remove(old, own);
  const slot = document.createElement("span");
  own.added(slot);
  slot.className = SLOT;
  slot.dataset.href = anchor.getAttribute("href") ?? "";
  anchor.prepend(slot);
  return slot;
}

const slotOf = (anchor: HTMLAnchorElement): HTMLElement | null => anchor.querySelector<HTMLElement>(`:scope > .${SLOT}`);
