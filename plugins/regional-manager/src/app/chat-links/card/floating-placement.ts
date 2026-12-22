import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { placeFloating, type FloatingPlacement } from "../../board/issue/hover-card/placement.ts";

export function useFloatingPlacement(link: HTMLAnchorElement, lost: () => void): { ref: RefObject<HTMLDivElement | null>; body: RefObject<HTMLDivElement | null>; placement: FloatingPlacement } {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<FloatingPlacement>(UNMEASURED);
  const follow = useCallback(() => {
    const card = ref.current;
    if (card === null || body.current === null) return;
    const next = placeFloating(link, { height: body.current.scrollHeight, width: card.offsetWidth });
    if (next === null) return lost();
    setPlacement((current) => (samePlacement(current, next) ? current : next));
  }, [link, lost]);
  useLayoutEffect(follow);
  useEffect(() => {
    let frame = requestAnimationFrame(function tick() {
      follow();
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [follow]);
  return { ref, body, placement };
}

const UNMEASURED: FloatingPlacement = { side: "below", cap: null, at: { left: 0, top: 0 } };

const samePlacement = (a: FloatingPlacement, b: FloatingPlacement): boolean => a.side === b.side && a.cap === b.cap && JSON.stringify(a.at) === JSON.stringify(b.at);
