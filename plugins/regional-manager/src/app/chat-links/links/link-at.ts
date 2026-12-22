import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import { useCallback } from "react";
import { parseIssueHref, type IssueLink } from "../../../model/issue/link/issue-link.ts";
import { cardLinkOf } from "../card/link-hover-card.tsx";

export type FoundLink = { anchor: HTMLAnchorElement; link: IssueLink };

export function linkOfNode(node: EventTarget | null, linkAt: (target: EventTarget | null) => FoundLink | null): HTMLAnchorElement | null {
  return node instanceof Node ? (cardLinkOf(node) ?? linkAt(node)?.anchor ?? null) : null;
}

export const inPlaceOf = (link: HTMLAnchorElement, node: EventTarget | null): boolean => node instanceof Node && (link.contains(node) || cardLinkOf(node) === link);

export function useIssueLinkAt(): (target: EventTarget | null) => FoundLink | null {
  const pluginId = experimental_usePluginId();
  return useCallback((target) => {
    const anchor = target instanceof Element ? target.closest<HTMLAnchorElement>(LINKS) : null;
    const link = anchor === null ? null : parseIssueHref(pluginId, anchor.getAttribute("href") ?? "");
    return anchor === null || link === null ? null : { anchor, link };
  }, [pluginId]);
}

export const MESSAGE = "[data-markdown-preview]";
export const LINKS = `${MESSAGE} a[href]`;
