import { useCallback, type RefObject } from "react";
import { Card, type HoverCardProps } from "../../board/issue/hover-card/hover-card.tsx";
import { useFloatingPlacement } from "./floating-placement.ts";

export function LinkHoverCard({ link, ...props }: HoverCardProps & { link: HTMLAnchorElement }) {
  const { ref, body, placement } = useFloatingPlacement(link, props.presence.close);
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      if (element === null) return;
      cardLinks.set(element, link);
      linkBodies.set(link, body);
    },
    [ref, body, link],
  );
  const trigger = useCallback(() => link, [link]);
  return <Card {...props} attach={attach} place={{ kind: "floating", placement, body }} className={`rmi-card ${FLOATING_CARD}`} trigger={trigger} />;
}

export function cardLinkOf(node: Node): HTMLAnchorElement | undefined {
  const card = (node instanceof Element ? node : node.parentElement)?.closest(`.${FLOATING_CARD}`);
  return card === null || card === undefined ? undefined : cardLinks.get(card);
}

export function cappedBodyOf(link: HTMLAnchorElement): HTMLElement | null {
  const body = linkBodies.get(link)?.current ?? null;
  return body !== null && body.tabIndex === 0 ? body : null;
}

const FLOATING_CARD = "rmi-card-floating";

const cardLinks = new WeakMap<Element, HTMLAnchorElement>();
const linkBodies = new WeakMap<HTMLAnchorElement, RefObject<HTMLDivElement | null>>();
