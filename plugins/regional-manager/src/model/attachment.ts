import { z } from "zod";
import { ONE_LINE } from "./one-line.ts";
import type { CoordinatorId } from "./role.ts";

export const attachmentIdSchema = z.uuid().brand<"attachmentId">();
export type AttachmentId = z.infer<typeof attachmentIdSchema>;

export const MAX_ATTACHMENTS = 5;

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export const attachmentTypeSchema = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "video/webm", "video/quicktime", "text/plain; charset=utf-8", "text/markdown; charset=utf-8", "application/json"]);
export type AttachmentType = z.infer<typeof attachmentTypeSchema>;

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

export function attachmentType(name: string): AttachmentType | null {
  const extension = /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase();
  return extension !== undefined && Object.hasOwn(TYPES, extension) ? (TYPES[extension] ?? null) : null;
}

export const ATTACHMENT_LIMITS = `up to ${MAX_ATTACHMENTS} files of at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB each, of type ${Object.keys(TYPES)
  .map((extension) => `.${extension}`)
  .join(", ")}`;

export const aboutSchema = z.string().trim().min(1).max(160).regex(ONE_LINE);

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

const attachmentSchema = z.object({
  id: attachmentIdSchema,
  name: z.string().min(1),
  about: z.string().min(1),
  type: attachmentTypeSchema,
  size: z.number().int().min(1),
});
export type Attachment = z.infer<typeof attachmentSchema>;

export const attachmentsSchema = z.array(attachmentSchema).max(MAX_ATTACHMENTS);

export const storedAttachmentsSchema = attachmentsSchema.default([]);

export type CopiedFile = Pick<Attachment, "id" | "name" | "type"> & { bytes: Uint8Array };

export type CopiedAttachment = Attachment & CopiedFile;

export type Unattached<T> = T extends unknown ? Omit<T, "attachments"> : never;

export type Copied<T> = T extends unknown ? Omit<T, "attachments"> & { attachments: CopiedAttachment[] } : never;

export function imageTypeOf(bytes: Uint8Array): AttachmentType | null {
  const opens = (signature: readonly number[], at = 0) => signature.every((byte, i) => bytes[at + i] === byte);
  if (opens([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (opens([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (opens([0x47, 0x49, 0x46, 0x38]) && (opens([0x37, 0x61], 4) || opens([0x39, 0x61], 4))) return "image/gif";
  if (opens([0x52, 0x49, 0x46, 0x46]) && opens([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

export const isImage = (attachment: Pick<Attachment, "type">): boolean => attachment.type.startsWith("image/");

export const opensInPanel = (attachment: Pick<Attachment, "type">): boolean => attachment.type.startsWith("text/markdown");

export function attachmentsText(attachments: readonly Attachment[], title: "Attachments" | "The verifier's attachments"): string {
  if (attachments.length === 0) return "";
  const lines = attachments.map(({ name, about, type, size }) => `- ${name} (${kindOf(type)}, ${sizeText(size)}): ${about}`);
  return `#### ${title}\n\nFiles the user sees in the issue's feed; you get their names, not their contents.\n\n${lines.join("\n")}`;
}

export const ATTACHMENT_ROUTE = "/attachment";

export const attachmentUrl = (managerId: CoordinatorId, id: AttachmentId): string => `/api/v1/plugins/regional-manager/http${ATTACHMENT_ROUTE}?manager=${managerId}&id=${id}`;

export const sizeText = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

const kindOf = (type: AttachmentType): string => (type.startsWith("image/") ? "image" : type.startsWith("video/") ? "recording" : "text");
