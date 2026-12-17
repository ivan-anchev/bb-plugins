// The images a manager's Markdown shows: a question's context and its options' details, or a chat
// note's visual and details, as `![alt](path)`, each a PNG, JPEG, WebP or GIF in the manager's
// environment or thread storage, as a UI direction's capture. The tool copies each into the plugin's
// keeping (copy-in.ts) and points its image at the copy (the attachment route), with the file's name
// as its title, before what shows it is stored: stored text never holds a local path, and the image
// shows as written once the file is gone. An image the plugin can't take refuses the whole call,
// naming the image and why.
import { attachmentUrl, type CopiedFile } from "../../model/attachment.ts";
import { markdownDefinitions, markdownImages, replacedDefinitions, replacedImages, type MarkdownDefinition, type MarkdownImage } from "../../model/markdown.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { imageCopier, RelativePaths } from "./copy-in.ts";

/** Copies in the images at `paths` (copy-in.ts imageCopier). */
export type CopyImages = ReturnType<typeof imageCopier>;

/**
 * What a call takes of the images its Markdown shows. `max`: the most it copies in, named in a
 * refusal as in `scope` ("one question"), counted in `counted` ("its context and options' details
 * together"). `others`: an image that isn't a local file given inline (a web address, a data: URI, a
 * reference) is refused, as a question's must all be frozen with it; or kept as written, for bb to
 * draw as it draws a message's, as a chat note's is, but for a reference whose definition names a
 * local file, which is copied in and the definition pointed at the copy. `relativePaths`: where a
 * path that isn't absolute is read from (copy-in.ts).
 */
type ImagePolicy = { max: number; scope: string; counted: string; others: "refuse" | "keep"; relativePaths: RelativePaths };

/**
 * Each image the Markdown `texts` show copied in, with `kept`, which points a text's images, and the
 * definitions its reference images use, at their copies, and the files to store beside what shows
 * them; or why the call is refused, in lines naming each image and what is wrong with it.
 */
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

// ------------------------------------------------------------------ layer 2

/** `text` with each local image given inline pointed at its copy, and every other image as written. */
const pointedImages = (text: string, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string =>
  replacedImages(text, (image) => (givenRefusal(image) === null ? keptSource(image, managerId, copies) : text.slice(image.start, image.end)));

/** `text` with each definition a reference image of it uses, whose file was copied in, pointed at the copy; every other as written. */
function pointedDefinitions(text: string, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string {
  const used = new Set(localImageDefinitions(text).map(({ identifier }) => identifier));
  return replacedDefinitions(text, (definition) => {
    const file = copies.get(definition.url);
    return used.has(definition.identifier) && file !== undefined ? `[${definition.label}]: ${attachmentUrl(managerId, file.id)} "${titleOf(file)}"` : text.slice(definition.start, definition.end);
  });
}

/** The definitions `text`'s reference images use that name a local file: a web address or a data: URI is drawn by bb as written. */
function localImageDefinitions(text: string): MarkdownDefinition[] {
  const referenced = new Set(markdownImages(text).flatMap((image) => (image.kind === "reference" ? [image.identifier] : [])));
  return markdownDefinitions(text).filter(({ identifier, url }) => referenced.has(identifier) && url !== "" && !isDrawnAsWritten(url));
}

/** Why the images as written refuse the call before any file is read, a line per image or the count; null when each can be tried. */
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

/** The paths the images were written with, each once, so a file shown twice is copied once. why exact: a path reaches bb's read byte for byte. */
const pathsOf = (images: readonly MarkdownImage[]): string[] => [...new Set(images.flatMap((image) => (image.kind === "inline" ? [image.url] : [])))];

/** Why an image as written can't be copied in, before any file is read; null when it can be tried. why: only a file in the manager's environment can be frozen with what shows it. */
function givenRefusal(image: MarkdownImage): string | null {
  if (image.kind === "reference") return "give its path inline, as ![alt](path), not by a reference.";
  if (/^https?:/i.test(image.url)) return "it is a web address; save the image as a file in your environment or thread storage, and give its absolute path.";
  if (/^data:/i.test(image.url)) return "it is a data: URI; save the image as a file in your environment or thread storage, and give its absolute path.";
  return null;
}

/** Whether bb draws an image's address as it is, with nothing to copy in: a web address or a data: URI. */
const isDrawnAsWritten = (url: string): boolean => /^(https?|data):/i.test(url);

/** A copy's title: its file's name, `\`, `"` and `|` escaped. why `|`: a backslash before it is read the same anywhere, and in a table cell it keeps the cell whole. */
const titleOf = (file: CopiedFile): string => file.name.replace(/[\\"|]/g, (character) => `\\${character}`);

/** An image as the refusal names it: as written, cut to a line. */
const sourceText = (image: MarkdownImage): string => (image.kind === "inline" ? `![${image.alt}](${image.url.length > 120 ? `${image.url.slice(0, 120)}…` : image.url})` : `![${image.alt}][…]`);

/**
 * The image pointed at its copy, its file's name as its title, its alt text as written. why the alt's
 * own source: it keeps the escapes that hold it where it sits, as `\|` in a table cell. why throw: it is called only for a local file given inline, and each of those was
 * copied in, or the call was refused.
 */
function keptSource(image: MarkdownImage, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string {
  const file = image.kind === "inline" ? copies.get(image.url) : undefined;
  if (image.kind !== "inline" || file === undefined) throw new Error(`${sourceText(image)} was not copied in`);
  return `![${image.altSource}](${attachmentUrl(managerId, file.id)} "${titleOf(file)}")`;
}
