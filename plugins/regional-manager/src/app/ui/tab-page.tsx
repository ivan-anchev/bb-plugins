// The page a regional manager's side-panel tab draws in (the Board, an issue's tab): the element that
// scrolls, its column centred in a wide panel.
import type { ReactNode } from "react";

export function TabPage({ children }: { children: ReactNode }) {
  return (
    // why the tab stop: the page scrolls, and the keyboard scrolls only what has focus (REVIEW.md).
    <div data-rmi-tab-page tabIndex={0} className="h-full min-h-0 overflow-y-auto bg-background text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-4">{children}</div>
    </div>
  );
}

/**
 * Scrolls the tab page `element` is on, and nothing around it, to put `element` in the page's middle,
 * or as near as the page's length lets it. why not scrollIntoView: it scrolls every ancestor that
 * clips, and where the page can't centre an element near its end, bb's own panel scrolls the rest,
 * though it hides its overflow, so the whole tab sits shifted up in a box nobody can scroll back:
 * its top out of reach, a blank band under its end (BBP-224).
 */
export function centerInTabPage(element: HTMLElement): void {
  const page = element.closest<HTMLElement>("[data-rmi-tab-page]");
  if (page === null) throw new Error("centerInTabPage: the element is on no tab page");
  const { top, height } = element.getBoundingClientRect();
  const offset = top - page.getBoundingClientRect().top + page.scrollTop;
  // why no clamp: the browser keeps scrollTop between the page's top and its end.
  page.scrollTop = offset - (page.clientHeight - height) / 2;
}
