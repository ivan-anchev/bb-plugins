// An attachment: a file an agent handed in as evidence with its handoff, or a verifier with its
// verdict, copied into the plugin's keeping as that was recorded, and tied to it. Its record
// ({ id, name, about, type, size }) is kept inside that handoff's or verdict's JSON, so every reader
// of the one reads the other; its bytes are kept once, in attachment_files (attachments-store.ts),
// and served by the attachment route (attachment-route.ts). Nothing edits or deletes one but its manager's removal.
// An image a question's Markdown shows is kept the same way (question-images.ts).
import { z } from "zod";
import { ONE_LINE } from "./one-line.ts";
import type { CoordinatorId } from "./role.ts";

export const attachmentIdSchema = z.uuid().brand<"attachmentId">();
export type AttachmentId = z.infer<typeof attachmentIdSchema>;

/** How many files one handoff or verdict attaches at most. */
export const MAX_ATTACHMENTS = 5;

/** How large one attached file is at most, in bytes. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** The types the plugin serves attachments as. */
export const attachmentTypeSchema = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "video/webm", "video/quicktime", "text/plain; charset=utf-8", "text/markdown; charset=utf-8", "application/json"]);
export type AttachmentType = z.infer<typeof attachmentTypeSchema>;

/**
 * The extensions the plugin keeps, each with the type it is served as. why this list and no other:
 * nothing on it runs in bb's origin (no SVG, HTML or PDF), and it covers what proves work: a
 * screenshot, a short recording, a log, a written note. One table, so a type added here is added everywhere.
 */
const TYPES: Readonly<Record<string, AttachmentType>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  txt: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  json: "application/json",
};

/** The type a file named `name` is kept as, by its extension alone; null when the plugin keeps none of its kind. */
export function attachmentType(name: string): AttachmentType | null {
  const extension = /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase();
  // why Object.hasOwn: "constructor" or "toString" as an extension must not read the prototype.
  return extension !== undefined && Object.hasOwn(TYPES, extension) ? (TYPES[extension] ?? null) : null;
}

/** The limits in a sentence, as the role texts, the tool's instructions and each refusal quote them. */
export const ATTACHMENT_LIMITS = `up to ${MAX_ATTACHMENTS} files of at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB each, of type ${Object.keys(TYPES)
  .map((extension) => `.${extension}`)
  .join(", ")}`;

/** What an attachment shows, as its about line: one line of 1 to 160 characters, trimmed. */
export const aboutSchema = z.string().trim().min(1).max(160).regex(ONE_LINE);

/**
 * What agent_handoff and issue_verdict take: each file's absolute path in the caller's environment, as its shell sees
 * it, and what it shows. why the path untrimmed: it must reach bb's read byte for byte (REVIEW.md,
 * file paths). why neither a cap on the count nor the about line's rules here: a file that breaks
 * either is refused alone, as copy-in.ts does, and the handoff or verdict still records.
 */
export const givenAttachmentsSchema = z
  .array(
    z.object({
      path: z.string().describe("The file's absolute path in your environment, saved under $BB_THREAD_STORAGE."),
      about: z.string().describe('What it shows, in one line of at most 160 characters; open it "Criterion N:" when it proves one.'),
    }),
  )
  .default([])
  .describe(`Evidence files a person should see beside your claim: ${ATTACHMENT_LIMITS}. [] for none.`);
export type GivenAttachment = z.infer<typeof givenAttachmentsSchema>[number];

/**
 * An attachment's record, as its handoff or verdict keeps it. `name`: the file's base name as it was given,
 * never normalized. `size`: its bytes as stored.
 */
const attachmentSchema = z.object({
  id: attachmentIdSchema,
  name: z.string().min(1),
  about: z.string().min(1),
  type: attachmentTypeSchema,
  size: z.number().int().min(1),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** A handoff's or verdict's attachments, as its open round shows them. */
export const attachmentsSchema = z.array(attachmentSchema).max(MAX_ATTACHMENTS);

/** A handoff's or verdict's attachments as stored. why the default: one stored before attachments existed has none. */
export const storedAttachmentsSchema = attachmentsSchema.default([]);

/** A file as the plugin copied it in, before attachment_files stores it: its id, its base name as given, the type it is served as, and its bytes. */
export type CopiedFile = Pick<Attachment, "id" | "name" | "type"> & { bytes: Uint8Array };

/** An attachment as the plugin copied it in, before it is stored: its record and its bytes. */
export type CopiedAttachment = Attachment & CopiedFile;

/** A handoff before its files are copied in. why distributive: a handoff is a union by status, and each arm keeps its own fields. */
export type Unattached<T> = T extends unknown ? Omit<T, "attachments"> : never;

/**
 * A handoff as given, before it is stored: its attachments still carry their bytes, which the store
 * moves into attachment_files in the transaction that stores it (insertAttachments).
 */
export type Copied<T> = T extends unknown ? Omit<T, "attachments"> & { attachments: CopiedAttachment[] } : never;

/**
 * The image type `bytes` hold, by the signature they open with: PNG, JPEG, GIF or WebP; null for
 * anything else, as an error page saved under a .png name. why the bytes and not the name: an image
 * a question shows is frozen as asked, so one that can't draw must be refused while it can be fixed.
 */
export function imageTypeOf(bytes: Uint8Array): AttachmentType | null {
  const opens = (signature: readonly number[], at = 0) => signature.every((byte, i) => bytes[at + i] === byte);
  if (opens([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (opens([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (opens([0x47, 0x49, 0x46, 0x38]) && (opens([0x37, 0x61], 4) || opens([0x39, 0x61], 4))) return "image/gif";
  if (opens([0x52, 0x49, 0x46, 0x46]) && opens([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

/** Whether the feed shows it as a picture. */
export const isImage = (attachment: Pick<Attachment, "type">): boolean => attachment.type.startsWith("image/");

/** Whether pressing it opens it in bb's side panel, rendered, rather than downloading it: Markdown. */
export const opensInPanel = (attachment: Pick<Attachment, "type">): boolean => attachment.type.startsWith("text/markdown");

/**
 * A handoff's or a verdict's attachments as text under `title`, for catch-up and the next agent's
 * first message: each by name, kind, size and what it shows, never its path or bytes; "" when there
 * are none, so the section is left out.
 */
export function attachmentsText(attachments: readonly Attachment[], title: "Attachments" | "The verifier's attachments"): string {
  if (attachments.length === 0) return "";
  const lines = attachments.map(({ name, about, type, size }) => `- ${name} (${kindOf(type)}, ${sizeText(size)}): ${about}`);
  return `#### ${title}\n\nFiles the user sees in the issue's feed; you get their names, not their contents.\n\n${lines.join("\n")}`;
}

/** The route the bytes are served at, under /api/v1/plugins/regional-manager/http (attachment-route.ts). */
export const ATTACHMENT_ROUTE = "/attachment";

/** Where the app reads an attachment's bytes: same origin. why the manager in it: a URL reads only within its own manager. */
export const attachmentUrl = (managerId: CoordinatorId, id: AttachmentId): string => `/api/v1/plugins/regional-manager/http${ATTACHMENT_ROUTE}?manager=${managerId}&id=${id}`;

/** A size as people read it: "182 KB", "2.4 MB". */
export const sizeText = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// ------------------------------------------------------------------ layer 2

const kindOf = (type: AttachmentType): string => (type.startsWith("image/") ? "image" : type.startsWith("video/") ? "recording" : "text");
