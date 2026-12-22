import type { Nodes, Parent, RootContent } from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown } from "mdast-util-to-markdown";
import { parsedMarkdown } from "../../../model/markdown.ts";

export function inertHtml(text: string): string {
  const tree = parsedMarkdown(text);
  if (!holdsHtml(tree)) return text;
  htmlAsCode(tree);
  return toMarkdown(tree, { extensions: [gfmToMarkdown()] });
}

function holdsHtml(node: Nodes): boolean {
  return node.type === "html" || ("children" in node && node.children.some(holdsHtml));
}

function htmlAsCode(parent: Parent): void {
  const { children } = parent;
  children.forEach((child, n) => {
    if (child.type === "html") children[n] = BLOCK_HOLDERS.has(parent.type) ? { type: "code", lang: null, meta: null, value: child.value } : { type: "inlineCode", value: child.value };
    else if ("children" in child) htmlAsCode(child);
  });
  joinInlineCode(children);
}

const BLOCK_HOLDERS = new Set<string>(["root", "blockquote", "listItem", "footnoteDefinition"]);

function joinInlineCode(children: RootContent[]): void {
  for (let n = children.length - 1; n > 0; n -= 1) {
    const [before, after] = [children[n - 1], children[n]];
    if (before?.type !== "inlineCode" || after?.type !== "inlineCode") continue;
    before.value += after.value;
    children.splice(n, 1);
  }
}
