import { z } from "zod";
import { attachmentTypeSchema, type Attachment, type AttachmentId, type CopiedAttachment, type CopiedFile } from "../../model/attachment.ts";
import type { CoordinatorId } from "../../model/role.ts";
import type { Db } from "./rows.ts";

const fileRowSchema = z.object({ name: z.string().min(1), type: attachmentTypeSchema, bytes: z.instanceof(Uint8Array) });
type AttachmentFile = z.infer<typeof fileRowSchema>;

export function insertAttachments(db: Db, coordinatorId: CoordinatorId, copied: readonly CopiedAttachment[]): Attachment[] {
  insertFiles(db, coordinatorId, copied);
  return copied.map(({ bytes: _bytes, ...attachment }) => attachment);
}

export function insertFiles(db: Db, coordinatorId: CoordinatorId, files: readonly CopiedFile[]): void {
  const insert = db().prepare("INSERT INTO attachment_files (id, coordinator_id, name, type, bytes) VALUES (?, ?, ?, ?, ?)");
  for (const { id, name, type, bytes } of files) insert.run(id, coordinatorId, name, type, bytes);
}

export function attachmentsStore(db: Db) {
  return {
    attachmentFile(coordinatorId: CoordinatorId, id: AttachmentId): AttachmentFile | null {
      const row = db().prepare("SELECT name, type, bytes FROM attachment_files WHERE id = ? AND coordinator_id = ?").get(id, coordinatorId);
      return row === undefined ? null : fileRowSchema.parse(row);
    },
  };
}
