import "../../issue/hover-card/hover-card.css";
import { useEffect, useLayoutEffect, type ReactNode, type RefObject } from "react";
import { useEscapeToClose } from "../../../ui/hold-escape.ts";
import type { CardPresence } from "../../issue/hover-card/card-intent.ts";
import { useFollowingRowPlacement } from "../../issue/hover-card/placement.ts";
import { useHoverCards, type HoverCards } from "../../issue/hover-card/use-hover-card.ts";

export const usePropertyTips = (): HoverCards => useHoverCards("tip");

type TippedProps = { tips: HoverCards; tipKey: string; name: string; text: string; children: ReactNode };

export function Tipped({ tips, tipKey, name, text, children }: TippedProps) {
  const { gone } = tips;
  useEffect(() => () => gone(tipKey), [gone, tipKey]);
  return (
    <div className="rmi-tipped" {...tips.trigger(tipKey)}>
      {children}
      {tips.shown === tipKey && <PropertyTip presence={tips.presence(tipKey)} name={name} text={text} />}
    </div>
  );
}

function PropertyTip({ presence, name, text }: { presence: CardPresence; name: string; text: string }) {
  useEffect(() => presence.mounted(), [presence]);
  useEscapeToClose(true, presence.close);
  const { ref, body, placement } = useFollowingRowPlacement(presence.close);
  useKeptInsideHeader(ref);
  return (
    <div ref={ref} className="rmi-card rmi-tip" data-side={placement.side} aria-hidden>
      <div ref={body} className="rmi-tip-body">
        <b>{name}</b>
        {text}
      </div>
    </div>
  );
}

function useKeptInsideHeader(ref: RefObject<HTMLDivElement | null>): void {
  useLayoutEffect(() => {
    const tip = ref.current;
    const header = tip?.closest(".rmi-issue-head") ?? null;
    if (tip === null || header === null) return;
    tip.style.translate = "";
    const over = tip.getBoundingClientRect().right - header.getBoundingClientRect().right;
    if (over > 0) tip.style.translate = `${-over}px 0`;
  });
}
