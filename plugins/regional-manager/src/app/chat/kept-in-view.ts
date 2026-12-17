// Keeps a row where the reader pressed it while what it opens grows under it. why: bb holds a chat
// scrolled to its latest message, so opening long details at the bottom of a chat would scroll the
// row, and the start of the details, off the top of the screen. From the press until the reader
// scrolls or types, or the row closes, any scroll that moves the row is undone.
import { useEffect, useRef } from "react";

/** Starts keeping `row` in place (stopping any keep before it), and stops keeping it; stopped as the component unmounts. */
export function useKeptInView(): { keep(row: HTMLElement): void; release(): void } {
  const stop = useRef<(() => void) | null>(null);
  const release = () => {
    stop.current?.();
    stop.current = null;
  };
  useEffect(() => release, []);
  return {
    keep(row) {
      release();
      stop.current = keptInView(row);
    },
    release,
  };
}

// ------------------------------------------------------------------ layer 2

/** The reader's own ways of moving the page: each ends the keep. */
const READER_INPUT = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/** Undoes every scroll of `row`'s scroller that moves it from where it is now, until the reader moves the page; returns the stop. */
function keptInView(row: HTMLElement): () => void {
  const scroller = scrollerOf(row);
  if (scroller === null) return () => {};
  const top = row.getBoundingClientRect().top;
  const undo = () => {
    const drift = row.getBoundingClientRect().top - top;
    if (Math.abs(drift) >= 1) scroller.scrollTop += drift;
  };
  const stop = () => {
    scroller.removeEventListener("scroll", undo);
    for (const input of READER_INPUT) document.removeEventListener(input, stop, true);
  };
  scroller.addEventListener("scroll", undo);
  for (const input of READER_INPUT) document.addEventListener(input, stop, true);
  return stop;
}

/** The nearest element above `element` that scrolls it vertically; null when none does. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (/(auto|scroll)/u.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}
