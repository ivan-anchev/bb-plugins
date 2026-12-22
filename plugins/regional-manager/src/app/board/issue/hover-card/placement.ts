import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export type Side = { side: "below" | "above"; cap: number | null };

export type FloatingPlacement = Side & { at: { left: number } & ({ top: number } | { bottom: number }) };

type RowPlacementOptions = { anchorOf?: (card: HTMLElement) => Element | null; followsScroll?: boolean };

export function useRowPlacement({ anchorOf = (card) => card.parentElement, followsScroll = false }: RowPlacementOptions = {}): { ref: RefObject<HTMLDivElement | null>; placement: Side } {
  const ref = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Side>(UNMEASURED);
  const anchoring = useRef(anchorOf);
  const following = useRef(followsScroll);
  useLayoutEffect(() => {
    const card = ref.current;
    const anchor = card === null ? null : anchoring.current(card);
    if (card === null || anchor === null) return;
    const place = () => {
      const next = rowPlacement(anchor, card);
      setPlacement((now) => (now.side === next.side && now.cap === next.cap ? now : next));
    };
    place();
    const resizes = new ResizeObserver(place);
    resizes.observe(card);
    if (following.current) document.addEventListener("scroll", place, true);
    return () => {
      resizes.disconnect();
      document.removeEventListener("scroll", place, true);
    };
  }, []);
  return { ref, placement };
}

export function useFollowingRowPlacement(lost: () => void): { ref: RefObject<HTMLDivElement | null>; body: RefObject<HTMLDivElement | null>; placement: Side } {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Side>(UNMEASURED);
  const follow = useCallback(() => {
    const row = ref.current?.parentElement;
    if (row === null || row === undefined || body.current === null) return;
    const box = row.getBoundingClientRect();
    const bounds = visibleBounds(row);
    if (!overlaps(box, bounds)) return lost();
    const next = sideOf(box, body.current.scrollHeight, bounds);
    setPlacement((current) => (current.side === next.side && current.cap === next.cap ? current : next));
  }, [lost]);
  useLayoutEffect(follow);
  useEffect(() => {
    document.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    return () => {
      document.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [follow]);
  return { ref, body, placement };
}

export function placeFloating(link: HTMLElement, size: { height: number; width: number }): FloatingPlacement | null {
  const box = link.getBoundingClientRect();
  return overlaps(box, visibleBounds(link)) ? floatingPlacement(box, size) : null;
}

const UNMEASURED: Side = { side: "below", cap: null };

const GAP = 4;
const MIN_CAP = 96;
const MARGIN = 8;

type Edges = { top: number; bottom: number };

const rowPlacement = (row: Element, card: HTMLElement): Side => sideOf(row.getBoundingClientRect(), card.scrollHeight, visibleBounds(row));

function floatingPlacement(link: DOMRect, size: { height: number; width: number }): FloatingPlacement {
  const { side, cap } = sideOf(link, size.height, { top: 0, bottom: window.innerHeight });
  const left = Math.max(MARGIN, Math.min(link.left, window.innerWidth - size.width - MARGIN));
  return { side, cap, at: side === "below" ? { left, top: link.bottom + GAP } : { left, bottom: window.innerHeight - link.top + GAP } };
}

function sideOf(anchor: Edges, height: number, bounds: Edges): Side {
  const below = bounds.bottom - anchor.bottom - GAP;
  const above = anchor.top - bounds.top - GAP;
  if (height <= below) return { side: "below", cap: null };
  if (above > below) return { side: "above", cap: height <= above ? null : Math.max(above, MIN_CAP) };
  return { side: "below", cap: Math.max(below, MIN_CAP) };
}

const overlaps = (box: Edges, bounds: Edges): boolean => box.bottom >= bounds.top && box.top <= bounds.bottom;

function visibleBounds(el: Element): Edges {
  let bounds: Edges = { top: 0, bottom: window.innerHeight };
  for (let at = el.parentElement; at !== null; at = at.parentElement) {
    if (getComputedStyle(at).overflowY === "visible") continue;
    const { top, bottom } = at.getBoundingClientRect();
    bounds = { top: Math.max(bounds.top, top), bottom: Math.min(bounds.bottom, bottom) };
  }
  return bounds;
}
