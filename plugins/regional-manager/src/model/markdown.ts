// Markdown read as bb reads it (micromark, CommonMark and GFM), so the plugin judges a text by the
// same blocks bb's renderer draws: the tab's TabMarkdown before it hands text on, and a question's
// limits on the diagrams it holds.
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/** `text` parsed into its syntax tree, as bb parses it. */
export const parsedMarkdown = (text: string): Root => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });

/** The source of each ```mermaid code block in `text`, wherever it sits: at the top, in a list or in a quote. */
export function mermaidDiagrams(text: string): string[] {
  const diagrams: string[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "code" && node.lang?.toLowerCase() === "mermaid") diagrams.push(node.value);
    else if ("children" in node) node.children.forEach(visit);
  };
  visit(parsedMarkdown(text));
  return diagrams;
}
