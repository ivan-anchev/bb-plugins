import { attachmentUrl, type CopiedFile } from "../../model/attachment.ts";
import { markdownDefinitions, markdownImages, replacedDefinitions, replacedImages, type MarkdownDefinition, type MarkdownImage } from "../../model/markdown.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { imageCopier, RelativePaths } from "./copy-in.ts";

export type CopyImages = ReturnType<typeof imageCopier>;

type ImagePolicy = { max: number; scope: string; counted: string; others: "refuse" | "keep"; relativePaths: RelativePaths };

export async function keptImages(copy: CopyImages, threadId: string, managerId: CoordinatorId, texts: readonly (string | null)[], policy: ImagePolicy): Promise<{ kept: (text: string) => string; files: CopiedFile[] } | { refused: string }> {
  const written = texts.filter((text) => text !== null);
  const shown = written.flatMap(markdownImages);
  const images = policy.others === "keep" ? shown.filter((image) => givenRefusal(image) === null) : shown;
  const definitions = policy.others === "keep" ? written.flatMap(localImageDefinitions) : [];
  const refused = writtenRefusal(images, definitions, policy);
  if (refused !== null) return { refused };
  const copied = await copy(threadId, [...new Set([...pathsOf(images), ...definitions.map(({ url }) => url)])], policy.relativePaths);
  if ("refused" in copied) return { refused: copied.refused.map(({ path, reason }) => `- ${path}: ${reason}`).join("\n") };
  const kept = (text: string) => pointedDefinitions(pointedImages(text, managerId, copied.copied), managerId, copied.copied);
  return { kept, files: [...copied.copied.values()] };
}

const pointedImages = (text: string, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string =>
  replacedImages(text, (image) => (givenRefusal(image) === null ? keptSource(image, managerId, copies) : text.slice(image.start, image.end)));

function pointedDefinitions(text: string, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string {
  const used = new Set(localImageDefinitions(text).map(({ identifier }) => identifier));
  return replacedDefinitions(text, (definition) => {
    const file = copies.get(definition.url);
    return used.has(definition.identifier) && file !== undefined ? `[${definition.label}]: ${attachmentUrl(managerId, file.id)} "${titleOf(file)}"` : text.slice(definition.start, definition.end);
  });
}

function localImageDefinitions(text: string): MarkdownDefinition[] {
  const referenced = new Set(markdownImages(text).flatMap((image) => (image.kind === "reference" ? [image.identifier] : [])));
  return markdownDefinitions(text).filter(({ identifier, url }) => referenced.has(identifier) && url !== "" && !isDrawnAsWritten(url));
}

function writtenRefusal(images: readonly MarkdownImage[], definitions: readonly MarkdownDefinition[], { max, scope, counted }: ImagePolicy): string | null {
  const lines = images.flatMap((image) => {
    const reason = givenRefusal(image);
    return reason === null ? [] : [`- ${sourceText(image)}: ${reason}`];
  });
  if (lines.length > 0) return lines.join("\n");
  const sources = [...images.map(sourceText), ...definitions.map(({ label, url }) => `[${label}]: ${url}`)];
  if (sources.length > max) {
    const past = sources.slice(max).map((source) => `- ${source}: it is past the limit of ${max} images in ${scope}, in ${counted}.`);
    return [`The limit is ${max} images in ${scope}; this has ${sources.length}. Leave out:`, ...past].join("\n");
  }
  return null;
}

const pathsOf = (images: readonly MarkdownImage[]): string[] => [...new Set(images.flatMap((image) => (image.kind === "inline" ? [image.url] : [])))];

function givenRefusal(image: MarkdownImage): string | null {
  if (image.kind === "reference") return "give its path inline, as ![alt](path), not by a reference.";
  if (/^https?:/i.test(image.url)) return "it is a web address; save the image as a file in your environment or thread storage, and give its absolute path.";
  if (/^data:/i.test(image.url)) return "it is a data: URI; save the image as a file in your environment or thread storage, and give its absolute path.";
  return null;
}

const isDrawnAsWritten = (url: string): boolean => /^(https?|data):/i.test(url);

const titleOf = (file: CopiedFile): string => file.name.replace(/[\\"|]/g, (character) => `\\${character}`);

const sourceText = (image: MarkdownImage): string => (image.kind === "inline" ? `![${image.alt}](${image.url.length > 120 ? `${image.url.slice(0, 120)}…` : image.url})` : `![${image.alt}][…]`);

function keptSource(image: MarkdownImage, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string {
  const file = image.kind === "inline" ? copies.get(image.url) : undefined;
  if (image.kind !== "inline" || file === undefined) throw new Error(`${sourceText(image)} was not copied in`);
  return `![${image.altSource}](${attachmentUrl(managerId, file.id)} "${titleOf(file)}")`;
}
