import type { Definition, ImageReference, LinkReference, Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export const parsedMarkdown = (text: string): Root => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });

export function mermaidDiagrams(text: string): string[] {
  const diagrams: string[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "code" && node.lang?.toLowerCase() === "mermaid") diagrams.push(node.value);
    else if ("children" in node) node.children.forEach(visit);
  };
  visit(parsedMarkdown(text));
  return diagrams;
}

export type MarkdownImage = { kind: "inline"; alt: string; altSource: string; url: string; title: string | null; start: number; end: number } | { kind: "reference"; alt: string; identifier: string; start: number; end: number };

export type MarkdownDefinition = { identifier: string; label: string; url: string; start: number; end: number };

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

export function markdownDefinitions(text: string): MarkdownDefinition[] {
  const definitions = new Map<string, MarkdownDefinition>();
  const visit = (node: Nodes): void => {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, { identifier: node.identifier, label: node.label ?? node.identifier, url: node.url, ...sourceOf(node) });
    else if ("children" in node) node.children.forEach(visit);
  };
  visit(parsedMarkdown(text));
  return [...definitions.values()];
}

export function replacedDefinitions(text: string, replace: (definition: MarkdownDefinition) => string): string {
  return markdownDefinitions(text)
    .sort((a, b) => b.start - a.start)
    .reduce((out, definition) => out.slice(0, definition.start) + replace(definition) + out.slice(definition.end), text);
}

export function replacedImages(text: string, replace: (image: MarkdownImage) => string): string {
  let out = "";
  let from = 0;
  for (const image of markdownImages(text)) {
    out += text.slice(from, image.start) + replace(image);
    from = image.end;
  }
  return out + text.slice(from);
}

export const countedLength = (text: string): number => replacedImages(text, (image) => (image.kind === "inline" ? image.altSource : text.slice(image.start, image.end))).length;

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

function inlineSource(text: string, node: LinkReference | ImageReference, { url, title }: Definition): string {
  const { start, end } = sourceOf(node);
  const titled = title === null || title === undefined ? "" : ` "${title.replaceAll('"', '\\"')}"`;
  const destination = `(<${url}>${titled})`;
  if (node.type === "imageReference") return `![${altSourceOf(text.slice(start, end))}]${destination}`;
  const last = node.children.at(-1);
  const label = last === undefined ? "" : text.slice(start + 1, sourceOf(last).end);
  return `[${label}]${destination}`;
}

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

function codeSpanEnd(source: string, at: number): number {
  const run = /^`+/.exec(source.slice(at))?.[0] ?? "`";
  const close = new RegExp(`(?<!\`)${run}(?!\`)`, "g");
  close.lastIndex = at + run.length;
  const found = close.exec(source);
  return found === null ? at + run.length - 1 : found.index + run.length - 1;
}

function sourceOf(node: Nodes): { start: number; end: number } {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) throw new Error(`fromMarkdown gave a ${node.type} no place in its text`);
  return { start, end };
}
