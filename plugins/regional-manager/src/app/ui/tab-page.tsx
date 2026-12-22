import type { ReactNode } from "react";

export function TabPage({ children }: { children: ReactNode }) {
  return (
    <div data-rmi-tab-page tabIndex={0} className="h-full min-h-0 overflow-y-auto bg-background text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-3 py-4">{children}</div>
    </div>
  );
}

export function centerInTabPage(element: HTMLElement): void {
  const page = element.closest<HTMLElement>("[data-rmi-tab-page]");
  if (page === null) throw new Error("centerInTabPage: the element is on no tab page");
  const { top, height } = element.getBoundingClientRect();
  const offset = top - page.getBoundingClientRect().top + page.scrollTop;
  page.scrollTop = offset - (page.clientHeight - height) / 2;
}
