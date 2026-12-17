// Markdown read as bb reads it (micromark, CommonMark and GFM), so the plugin judges a text by the
// same blocks bb's renderer draws: the tab's TabMarkdown before it hands text on, and a question's
// limits on the diagrams and images it holds.
import type { Definition, ImageReference, LinkReference, Nodes, Root } from "mdast";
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
 * inline, with its destination as written and its alt text's own source (`altSource`, escapes kept,
 * so it can be written back where it sat, as in a table cell); or `![alt][ref]`, which names its
 * destination elsewhere.
 */
export type MarkdownImage = { kind: "inline"; alt: string; altSource: string; url: string; title: string | null; start: number; end: number } | { kind: "reference"; alt: string; identifier: string; start: number; end: number };

/** A link reference definition, `[label]: url "title"`, where its source runs: the first of its identifier, which every reference to it uses. */
export type MarkdownDefinition = { identifier: string; label: string; url: string; start: number; end: number };

/** Each image in `text`, in order, wherever it sits: in a paragraph, a list, a table or a quote. */
export function markdownImages(text: string): MarkdownImage[] {
  const images: MarkdownImage[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "image") {
      const at = sourceOf(node);
      images.push({ kind: "inline", alt: node.alt ?? "", altSource: altSourceOf(text.slice(at.start, at.end)), url: node.url, title: node.title ?? null, ...at });
    }
    else if (node.type === "imageReference") images.push({ kind: "reference", alt: node.alt ?? "", identifier: node.identifier, ...sourceOf(node) });
    else if ("children" in node) node.children.forEach(visit);
  };
  visit(parsedMarkdown(text));
  return images;
}

/** Each definition in `text` that references use, the first of each identifier, in order. */
export function markdownDefinitions(text: string): MarkdownDefinition[] {
  const definitions = new Map<string, MarkdownDefinition>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, { identifier: node.identifier, label: node.label ?? node.identifier, url: node.url, ...sourceOf(node) });
    else if ("children" in node) node.children.forEach(visit);
  };
  visit(parsedMarkdown(text));
  return [...definitions.values()];
}

/** `text` with each definition's source replaced by what `replace` makes of it. */
export function replacedDefinitions(text: string, replace: (definition: MarkdownDefinition) => string): string {
  return markdownDefinitions(text)
    .sort((a, b) => b.start - a.start)
    .reduce((out, definition) => out.slice(0, definition.start) + replace(definition) + out.slice(definition.end), text);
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

/**
 * A text's length as a question's limits count it: each inline image counted as its alt text alone.
 * why: crew_ask_user points an image at the plugin's copy, whose link runs longer than the path the
 * manager wrote, so a link counted would refuse, or no longer parse, text the manager kept in bounds.
 */
export const countedLength = (text: string): number => replacedImages(text, (image) => (image.kind === "inline" ? image.altSource : text.slice(image.start, image.end))).length;

/**
 * `text` with each link and image that names its destination by a reference (`[text][ref]`,
 * `[text][]`, `[ref]`, `![alt][ref]`) written inline with the destination its own definition gives,
 * and its definitions dropped; one whose definition it lacks is left as written. why: texts joined
 * into one document would share their definitions, the first of a name taking every link to it.
 */
export function inlinedReferences(text: string): string {
  const tree = parsedMarkdown(text);
  const definitions = new Map<string, Definition>();
  const references: (LinkReference | ImageReference)[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if (node.type === "linkReference" || node.type === "imageReference") references.push(node);
    if ("children" in node) node.children.forEach(visit);
  };
  visit(tree);
  const edits = [
    ...references.flatMap((node) => {
      const definition = definitions.get(node.identifier);
      return definition === undefined ? [] : [{ ...sourceOf(node), source: inlineSource(text, node, definition) }];
    }),
    ...[...definitions.values()].map((node) => ({ ...sourceOf(node), source: "" })),
  ].sort((a, b) => b.start - a.start);
  return edits.reduce((out, { start, end, source }) => out.slice(0, start) + source + out.slice(end), text);
}

/** A reference written inline: its text's own source, then the definition's destination and title. */
function inlineSource(text: string, node: LinkReference | ImageReference, { url, title }: Definition): string {
  const { start, end } = sourceOf(node);
  const titled = title === null || title === undefined ? "" : ` "${title.replaceAll('"', '\\"')}"`;
  const destination = `(<${url}>${titled})`;
  if (node.type === "imageReference") return `![${altSourceOf(text.slice(start, end))}]${destination}`;
  const last = node.children.at(-1);
  const label = last === undefined ? "" : text.slice(start + 1, sourceOf(last).end);
  return `[${label}]${destination}`;
}

/**
 * The source of an inline image's alt text, between its `![` and the `]` that closes it: brackets
 * inside nest, a backslash escapes the character after it, and a code span keeps what it holds.
 * why throw: the parser only makes an image of source that has one.
 */
function altSourceOf(source: string): string {
  let depth = 0;
  for (let i = 2; i < source.length; i++) {
    const character = source[i];
    if (character === "\\") i++;
    else if (character === "`") i = codeSpanEnd(source, i);
    else if (character === "[") depth++;
    else if (character === "]" && depth-- === 0) return source.slice(2, i);
  }
  throw new Error(`No end to the alt text of ${source}`);
}

/** Where the code span opening at `at` closes: the last backtick of the next run as long as its own, or its own run's end when none closes it. */
function codeSpanEnd(source: string, at: number): number {
  const run = /^`+/.exec(source.slice(at))?.[0] ?? "`";
  const close = new RegExp(`(?<!\`)${run}(?!\`)`, "g");
  close.lastIndex = at + run.length;
  const found = close.exec(source);
  return found === null ? at + run.length - 1 : found.index + run.length - 1;
}

/** Where a node's source runs in the text parsed. why throw: fromMarkdown places every node it makes. */
export function sourceOf(node: Nodes): { start: number; end: number } {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) throw new Error(`fromMarkdown gave a ${node.type} no place in its text`);
  return { start, end };
}
