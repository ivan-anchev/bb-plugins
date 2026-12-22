import { inPlaceOf, linkOfNode, MESSAGE, type FoundLink } from "./link-at.ts";

export function focusKept(linkAt: (target: EventTarget | null) => FoundLink | null) {
  let kept: { anchor: HTMLAnchorElement; href: string; message: Element; index: number; composer: HTMLElement | null } | null = null;
  const withKept = (node: EventTarget | null) => kept !== null && inPlaceOf(kept.anchor, node);
  const onFocusIn = (event: FocusEvent) => {
    if (withKept(event.target)) return;
    const anchor = linkOfNode(event.target, linkAt);
    kept = anchor === null ? null : keep(anchor);
  };
  const onFocusOut = (event: FocusEvent) => {
    if (!withKept(event.target) || withKept(event.relatedTarget)) return;
    const left = kept;
    queueMicrotask(() => {
      if (kept === left && left !== null && left.anchor.isConnected && !withKept(document.activeElement)) kept = null;
    });
  };
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  return {
    restore() {
      if (kept === null || kept.anchor.isConnected || !focusLost()) return;
      const links = sameLinks(kept.message, kept.href);
      const target = links[kept.index] ?? links.at(-1) ?? kept.composer;
      if (target?.isConnected) target.focus();
    },
    stop() {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    },
  };
}

const COMPOSER = '[contenteditable="true"]';

function focusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
}

function keep(anchor: HTMLAnchorElement) {
  const href = anchor.getAttribute("href") ?? "";
  const message = anchor.closest(MESSAGE) ?? anchor;
  return { anchor, href, message, index: sameLinks(message, href).indexOf(anchor), composer: composerOf(anchor) };
}

const sameLinks = (message: Element, href: string): HTMLAnchorElement[] => (message.isConnected ? [...message.querySelectorAll<HTMLAnchorElement>("a[href]")].filter((a) => a.getAttribute("href") === href) : []);

function composerOf(element: Element): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const composer = at.querySelector<HTMLElement>(COMPOSER);
    if (composer !== null) return composer;
  }
  return null;
}
