// The images a manager's Markdown shows: a question's context and its options' details, or a chat
// note's visual and details, as `![alt](path)`, each a PNG, JPEG, WebP or GIF in the manager's
// environment or thread storage, as a UI direction's capture. The tool copies each into the plugin's
// keeping (copy-in.ts) and points its image at the copy (the attachment route), with the file's name
// as its title, before what shows it is stored: stored text never holds a local path, and the image
// shows as written once the file is gone. An image the plugin can't take refuses the whole call,
// naming the image and why.
import { attachmentUrl, type CopiedFile } from "../../model/attachment.ts";
import { markdownImages, replacedImages, type MarkdownImage } from "../../model/markdown.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { imageCopier } from "./copy-in.ts";

/** Copies in the images at `paths` (copy-in.ts imageCopier). */
export type CopyImages = ReturnType<typeof imageCopier>;

/**
 * What a call takes of the images its Markdown shows. `max`: the most it copies in, named in a
 * refusal as in `scope` ("one question"), counted in `counted` ("its context and options' details
 * together"). `others`: an image that isn't a local file given inline (a web address, a data: URI, a
 * reference) is refused, as a question's must all be frozen with it; or kept as written, for bb to
 * draw as it draws a message's, as a chat note's is.
 */
type ImagePolicy = { max: number; scope: string; counted: string; others: "refuse" | "keep" };

/**
 * Each image the Markdown `texts` show copied in, with `kept`, which points a text's images at their
 * copies, and the files to store beside what shows them; or why the call is refused, in lines naming
 * each image and what is wrong with it.
 */
export async function keptImages(copy: CopyImages, threadId: string, managerId: CoordinatorId, texts: readonly (string | null)[], policy: ImagePolicy): Promise<{ kept: (text: string) => string; files: CopiedFile[] } | { refused: string }> {
  const shown = texts.filter((text) => text !== null).flatMap(markdownImages);
  const images = policy.others === "keep" ? shown.filter((image) => givenRefusal(image) === null) : shown;
  const refused = writtenRefusal(images, policy);
  if (refused !== null) return { refused };
  const copied = await copy(threadId, pathsOf(images));
  if ("refused" in copied) return { refused: copied.refused.map(({ path, reason }) => `- ${path}: ${reason}`).join("\n") };
  const kept = (text: string) => replacedImages(text, (image) => (givenRefusal(image) === null ? keptSource(image, managerId, copied.copied) : text.slice(image.start, image.end)));
  return { kept, files: [...copied.copied.values()] };
}

// ------------------------------------------------------------------ layer 2

/** Why the images as written refuse the call before any file is read, a line per image or the count; null when each can be tried. */
function writtenRefusal(images: readonly MarkdownImage[], { max, scope, counted }: ImagePolicy): string | null {
  const lines = images.flatMap((image) => {
    const reason = givenRefusal(image);
    return reason === null ? [] : [`- ${sourceText(image)}: ${reason}`];
  });
  if (lines.length > 0) return lines.join("\n");
  if (images.length > max) {
    const past = images.slice(max).map((image) => `- ${sourceText(image)}: it is past the limit of ${max} images in ${scope}, in ${counted}.`);
    return [`The limit is ${max} images in ${scope}; this has ${images.length}. Leave out:`, ...past].join("\n");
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

/** An image as the refusal names it: as written, cut to a line. */
const sourceText = (image: MarkdownImage): string => (image.kind === "inline" ? `![${image.alt}](${image.url.length > 120 ? `${image.url.slice(0, 120)}…` : image.url})` : `![${image.alt}][…]`);

/**
 * The image pointed at its copy, its file's name as its title, its alt text as written. why the alt's
 * own source: it keeps the escapes that hold it where it sits, as `\|` in a table cell. why `|` escaped
 * in the title too: a backslash before it is read the same anywhere, and in a table cell it keeps the
 * cell whole. why throw: it is called only for a local file given inline, and each of those was
 * copied in, or the call was refused.
 */
function keptSource(image: MarkdownImage, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string {
  const file = image.kind === "inline" ? copies.get(image.url) : undefined;
  if (image.kind !== "inline" || file === undefined) throw new Error(`${sourceText(image)} was not copied in`);
  return `![${image.altSource}](${attachmentUrl(managerId, file.id)} "${file.name.replace(/[\\"|]/g, (character) => `\\${character}`)}")`;
}
