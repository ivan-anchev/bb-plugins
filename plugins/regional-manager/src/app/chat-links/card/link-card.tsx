import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { IssueLink } from "../../../model/issue/link/issue-link.ts";
import { useCardIntent, type CardIntent } from "../../board/issue/hover-card/card-intent.ts";
import { useBoardIssue } from "../../board/use-board-issue.ts";
import type { DecoratedLink } from "../links/decorated-links.ts";
import { inPlaceOf, linkOfNode, useIssueLinkAt, type FoundLink } from "../links/link-at.ts";
import { cappedBodyOf, cardLinkOf, LinkHoverCard } from "./link-hover-card.tsx";

export function LinkCard({ links }: { links: readonly DecoratedLink[] }): ReactNode {
  const { shown, intent } = useCardIntent<HTMLAnchorElement>();
  const linkAt = useIssueLinkAt();
  useLinkTriggers(intent, shown, linkAt);
  const found = shown === null ? undefined : links.find(({ slot }) => slot.parentElement === shown);
  return shown === null || found === undefined ? null : createPortal(<IssueCard anchor={shown} link={found.link} intent={intent} />, document.body);
}

function useLinkTriggers(intent: CardIntent<HTMLAnchorElement>, shown: HTMLAnchorElement | null, linkAt: (target: EventTarget | null) => FoundLink | null): void {
  useEffect(() => {
    const crossing = (event: PointerEvent | FocusEvent, act: (link: HTMLAnchorElement) => void) => {
      const link = linkOfNode(event.target, linkAt);
      if (link !== null && !inPlaceOf(link, event.relatedTarget)) act(link);
    };
    const onOver = (event: PointerEvent) => {
      if (event.pointerType !== "touch") crossing(event, intent.enter);
    };
    const onPress = (event: PointerEvent) => {
      if (!inCard(event.target)) intent.press();
    };
    const onTab = (event: KeyboardEvent) => {
      if (event.key === "Tab" && shown !== null) tabThroughCard(event, shown);
    };
    const stops = [
      listen("pointerover", onOver),
      listen("pointerout", (event) => crossing(event, intent.leave)),
      listen("focusin", (event) => crossing(event, intent.focus)),
      listen("focusout", (event) => crossing(event, intent.blur)),
      listen("keydown", onTab),
      listen("pointerdown", onPress, true),
    ];
    return () => stops.forEach((stop) => stop());
  }, [intent, shown, linkAt]);
}

function tabThroughCard(event: KeyboardEvent, link: HTMLAnchorElement): void {
  const body = cappedBodyOf(link);
  if (body === null) return;
  if (event.target === link && !event.shiftKey) {
    event.preventDefault();
    body.focus();
  } else if (event.target === body) {
    link.focus();
    if (event.shiftKey) event.preventDefault();
  }
}

function listen<Type extends keyof DocumentEventMap>(type: Type, listener: (event: DocumentEventMap[Type]) => void, capture = false): () => void {
  document.addEventListener(type, listener, capture);
  return () => document.removeEventListener(type, listener, capture);
}

const inCard = (node: EventTarget | null): boolean => node instanceof Node && cardLinkOf(node) !== undefined;

function IssueCard({ anchor, link, intent }: { anchor: HTMLAnchorElement; link: IssueLink; intent: CardIntent<HTMLAnchorElement> }) {
  const { read, issues, issue } = useBoardIssue(link.coordinatorId, link.issueId);
  const presence = intent.presence(anchor);
  if (issues === undefined || issue === undefined) return null;
  return <LinkHoverCard issue={issue} issues={issues} link={anchor} presence={presence} failure={read.error?.message} />;
}
