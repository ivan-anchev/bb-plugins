import { experimental_useAppPanel, type ExperimentalOpenTabOptions } from "@get-bb/plugin-sdk/app";
import { z } from "zod";

export const PAGE_TAB = { id: "page", context: { kind: "thread" }, availability: "action" } as const;

export const pageTabParamsSchema = z.object({ threadId: z.string().min(1), file: z.string().min(1) });
export type Page = z.infer<typeof pageTabParamsSchema>;

export function useOpenPage(): (page: Page) => void {
  const panel = experimental_useAppPanel();
  return (page) => panel.openTab(pageTabOf(page));
}

const pageTabOf = (page: Page): ExperimentalOpenTabOptions => ({ tab: PAGE_TAB, params: page, title: page.file.split("/").at(-1) ?? page.file });

export const pageDirective = ({ file }: Page): string => `::inline-vis{source="thread-storage" file="${file}"}`;

const DIRECTIVE = /^[ \t]*::inline-vis\{([^}\n]*)\}[ \t]*$/gmu;
const ATTRIBUTE = /([A-Za-z][\w-]*)="([^"]*)"/gu;
const SIDEBAR_CONTROL = /^Open (.+) in sidebar$/u;

export function storagePageOf(control: Element, content: string): string | null {
  const file = SIDEBAR_CONTROL.exec(control.getAttribute("aria-label") ?? "")?.[1];
  return file !== undefined && storagePagesIn(content).has(file) ? file : null;
}

function storagePagesIn(content: string): Set<string> {
  const directives = [...content.matchAll(DIRECTIVE)].map(([, attributes = ""]) => new Map([...attributes.matchAll(ATTRIBUTE)].map(([, name = "", value = ""]) => [name, value])));
  return new Set(
    directives.flatMap((attributes) => {
      const file = attributes.get("file");
      return attributes.get("source") === "thread-storage" && file !== undefined ? [asInlineVisNames(file)] : [];
    }),
  );
}

const asInlineVisNames = (file: string): string =>
  file
    .trim()
    .replace(/\\/gu, "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
