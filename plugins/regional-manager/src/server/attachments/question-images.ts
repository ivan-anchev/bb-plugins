// The images a question shows: written into its context and its options' details as Markdown,
// `![alt](path)`, each a PNG, JPEG, WebP or GIF in the manager's environment or thread storage, as a
// UI direction's capture. crew_ask_user copies each into the plugin's keeping (copy-in.ts) and points
// its image at the copy (the attachment route), with the file's name as its title, before the question
// is stored: stored text never holds a local path, and the image shows as asked once the file is gone.
// An image the plugin can't take refuses the whole question, naming the image and why.
import { attachmentUrl, type CopiedFile } from "../../model/attachment.ts";
import { contextSchema, optionsSchema, type Option } from "../../model/decision.ts";
import { markdownImages, replacedImages, type MarkdownImage } from "../../model/markdown.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { imageCopier } from "./copy-in.ts";

/** The most images one question shows, in its context and its options' details together. */
const MAX_QUESTION_IMAGES = 6;

/** A question's Markdown as asked: its context (null: none) and its options. */
type Asked = { context: string | null; options: Option[] };

/** Copies in the images at `paths` (copy-in.ts imageCopier). */
export type CopyImages = ReturnType<typeof imageCopier>;

/**
 * The question with each image its Markdown shows copied in and pointed at its copy, with the files
 * to store beside it; or why it is refused, in lines naming each image and what is wrong with it.
 */
export async function keptImages(copy: CopyImages, threadId: string, managerId: CoordinatorId, asked: Asked): Promise<(Asked & { files: CopiedFile[] }) | { refused: string }> {
  const images = textsOf(asked).flatMap(markdownImages);
  const refused = writtenRefusal(images);
  if (refused !== null) return { refused };
  const copied = await copy(threadId, pathsOf(images));
  if ("refused" in copied) return { refused: copied.refused.map(({ path, reason }) => `- ${path}: ${reason}`).join("\n") };
  return limitsKept(pointedAtCopies(asked, managerId, copied.copied), [...copied.copied.values()]);
}

// ------------------------------------------------------------------ layer 2

const textsOf = ({ context, options }: Asked): string[] => [context, ...options.map(({ details }) => details)].filter((text) => text !== null);

/** Why the images as written refuse the question before any file is read, a line per image or the count; null when each can be tried. */
function writtenRefusal(images: readonly MarkdownImage[]): string | null {
  const lines = images.flatMap((image) => {
    const reason = givenRefusal(image);
    return reason === null ? [] : [`- ${sourceText(image)}: ${reason}`];
  });
  if (lines.length > 0) return lines.join("\n");
  if (images.length > MAX_QUESTION_IMAGES) return `The limit is ${MAX_QUESTION_IMAGES} images in one question, in its context and options' details together; this has ${images.length}.`;
  return null;
}

/** The paths the images were written with, each once, so a file shown twice is copied once. why exact: a path reaches bb's read byte for byte. */
const pathsOf = (images: readonly MarkdownImage[]): string[] => [...new Set(images.flatMap((image) => (image.kind === "inline" ? [image.url] : [])))];

/** The question with each image pointed at its copy in `copies`, by the path it was written with. */
function pointedAtCopies(asked: Asked, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): Asked {
  const kept = (text: string) => replacedImages(text, (image) => keptSource(image, managerId, copies));
  return { context: asked.context === null ? null : kept(asked.context), options: asked.options.map((option) => ({ ...option, details: option.details === null ? null : kept(option.details) })) };
}

/** Why an image as written can't be copied in, before any file is read; null when it can be tried. why: only a file in the manager's environment is frozen with the question. */
function givenRefusal(image: MarkdownImage): string | null {
  if (image.kind === "reference") return "give its path inline, as ![alt](path), not by a reference.";
  if (/^https?:/i.test(image.url)) return "it is a web address; save the image as a file in your environment or thread storage, and give its absolute path.";
  if (/^data:/i.test(image.url)) return "it is a data: URI; save the image as a file in your environment or thread storage, and give its absolute path.";
  return null;
}

/** An image as the refusal names it: as written, cut to a line. */
const sourceText = (image: MarkdownImage): string => (image.kind === "inline" ? `![${image.alt}](${image.url.length > 120 ? `${image.url.slice(0, 120)}…` : image.url})` : `![${image.alt}][…]`);

/** The image pointed at its copy, its file's name as its title. why throw: a reference refused the question, and every inline image's path was copied in, or the question was refused. */
function keptSource(image: MarkdownImage, managerId: CoordinatorId, copies: ReadonlyMap<string, CopiedFile>): string {
  const file = image.kind === "inline" ? copies.get(image.url) : undefined;
  if (image.kind !== "inline" || file === undefined) throw new Error(`${sourceText(image)} was not copied in`);
  return `![${escaped(image.alt, /[\\[\]]/g)}](${attachmentUrl(managerId, file.id)} "${escaped(file.name, /[\\"]/g)}")`;
}

const escaped = (text: string, special: RegExp): string => text.replace(special, (character) => `\\${character}`);

/**
 * The question as kept, still within its limits once each image points at its copy, which may run
 * longer than its path did; or why not, as the limits word it.
 */
function limitsKept(kept: Asked, files: CopiedFile[]): (Asked & { files: CopiedFile[] }) | { refused: string } {
  const context = kept.context === null ? null : contextSchema.safeParse(kept.context);
  // why each option as asked: a label alone, or with its details; the schema reads no stored null.
  const options = optionsSchema.safeParse(kept.options.map(({ label, details }) => (details === null ? label : { label, details })));
  const issues = [...(context?.success === false ? context.error.issues : []), ...(options.success ? [] : options.error.issues)];
  if (issues.length > 0) return { refused: `With its images pointed at their copies, which run longer than their paths: ${issues.map(({ message }) => message).join("; ")}. Shorten it.` };
  return { ...kept, files };
}
