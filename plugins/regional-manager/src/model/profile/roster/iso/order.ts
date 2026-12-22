import type { Part } from "./part.ts";
import type { Span } from "./plane.ts";

const TOUCHING = 1e-6;

export function backToFront(parts: readonly Part[]): Part[] {
  const visited = new Set<Part>();
  const ordered: Part[] = [];
  function visit(part: Part) {
    if (visited.has(part)) return;
    visited.add(part);
    for (const other of parts) if (other !== part && covers(part, other, parts)) visit(other);
    ordered.push(part);
  }
  parts.forEach(visit);
  return ordered;
}

function covers(front: Part, back: Part, placed: readonly Part[]): boolean {
  if (!overlaps(front.seen, back.seen)) return false;
  const isBehind = endsBeforeOnSomeAxis(back.room, front.room);
  const isAhead = endsBeforeOnSomeAxis(front.room, back.room);
  if (isBehind !== isAhead) return isBehind;
  return !isBehind && placed.indexOf(back) < placed.indexOf(front);
}

const endsBeforeOnSomeAxis = (a: readonly Span[], b: readonly Span[]): boolean => a.some(([, end], i) => end <= b[i][0] + TOUCHING);
const overlaps = (a: readonly Span[], b: readonly Span[]): boolean => a.every(([from, to], i) => from < b[i][1] - TOUCHING && b[i][0] < to - TOUCHING);
