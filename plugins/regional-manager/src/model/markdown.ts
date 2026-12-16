// Markdown read as bb reads it (micromark, CommonMark and GFM), so the plugin judges a text by the
// same blocks bb's renderer draws: the tab's TabMarkdown before it hands text on, and a question's
// limits on the diagrams and images it holds.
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

/**
 * An image in a text, where its source runs (`start` to `end`, as offsets): `![alt](url "title")`
 * inline, with its destination as written; or `![alt][ref]`, which names its destination elsewhere.
 */
export type MarkdownImage = { kind: "inline"; alt: string; url: string; title: string | null; start: number; end: number } | { kind: "reference"; alt: string; start: number; end: number };

/** Each image in `text`, in order, wherever it sits: in a paragraph, a list, a table or a quote. */
export function markdownImages(text: string): MarkdownImage[] {
  const images: MarkdownImage[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "image") images.push({ kind: "inline", alt: node.alt ?? "", url: node.url, title: node.title ?? null, ...sourceOf(node) });
    else if (node.type === "imageReference") images.push({ kind: "reference", alt: node.alt ?? "", ...sourceOf(node) });
    else if ("children" in node) node.children.forEach(visit);
  };
  visit(parsedMarkdown(text));
  return images;
}

/** `text` with each image's source replaced by what `replace` makes of it. */
export function replacedImages(text: string, replace: (image: MarkdownImage) => string): string {
  let out = "";
  let from = 0;
  for (const image of markdownImages(text)) {
    out += text.slice(from, image.start) + replace(image);
    from = image.end;
  }
  return out + text.slice(from);
}

/** Where a node's source runs in the text parsed. why throw: fromMarkdown places every node it makes. */
function sourceOf(node: Nodes): { start: number; end: number } {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) throw new Error(`fromMarkdown gave a ${node.type} no place in its text`);
  return { start, end };
}
