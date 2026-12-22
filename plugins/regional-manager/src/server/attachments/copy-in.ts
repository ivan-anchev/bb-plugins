import { randomUUID } from "node:crypto";
import { basename, isAbsolute, join, relative } from "node:path/posix";
import { messageOf } from "../../error-text.ts";
import { aboutSchema, ATTACHMENT_LIMITS, attachmentIdSchema, attachmentType, imageTypeOf, isImage, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, type AttachmentType, type CopiedAttachment, type CopiedFile, type GivenAttachment } from "../../model/attachment.ts";
import { listedThreads } from "../agents/threads.ts";

export type Refusal = { path: string; reason: string };

export type CopyIn = { copied: CopiedAttachment[]; refused: Refusal[] };

type ListedThread = { id: string; environmentId: string | null; archivedAt: number | null; deletedAt: number | null };

type CopyInBb = {
  sdk: {
    threads: {
      list(args: { threadIds: string[]; includeHidden: true; limit: number }): Promise<ListedThread[]>;
      storageLocation(args: { threadId: string }): Promise<{ hostId: string; storageRootPath: string }>;
    };
    environments: { get(args: { environmentId: string }): Promise<{ hostId: string; path: string | null }> };
    files: { read(args: { hostId: string; rootPath: string; path: string }): Promise<{ content: string; contentEncoding: "base64" | "utf8" }> };
  };
};

export function attachmentCopier(bb: CopyInBb) {
  return async (threadId: string, given: readonly GivenAttachment[]): Promise<CopyIn> => {
    if (given.length === 0) return { copied: [], refused: [] };
    const places = await placesOf(bb, threadId).catch((error: unknown) => ({ unread: messageOf(error) }));
    if ("unread" in places) return { copied: [], refused: given.map(({ path }) => ({ path, reason: `the plugin couldn't read where your environment is (${places.unread}).` })) };
    const each = await Promise.all(given.map((one, i) => (i < MAX_ATTACHMENTS ? copyOne(bb, places.all, one) : { path: one.path, reason: OVER_COUNT })));
    return {
      copied: each.filter((one): one is CopiedAttachment => !("reason" in one)),
      refused: each.filter((one): one is Refusal => "reason" in one),
    };
  };
}

export type RelativePaths = "refuse" | "thread-storage";

export function imageCopier(bb: CopyInBb) {
  return async (threadId: string, paths: readonly string[], relativePaths: RelativePaths): Promise<{ copied: ReadonlyMap<string, CopiedFile> } | { refused: Refusal[] }> => {
    if (paths.length === 0) return { copied: new Map() };
    const places = await placesOf(bb, threadId).catch((error: unknown) => ({ unread: messageOf(error) }));
    if ("unread" in places) return { refused: paths.map((path) => ({ path, reason: `the plugin couldn't read where your environment is (${places.unread}).` })) };
    const readFrom = (path: string): string => (relativePaths === "thread-storage" && !isAbsolute(path) ? join(places.storage.root, path) : path);
    const each = await Promise.all(paths.map(async (path) => [path, asDrawn(path, givenPath(path, await copyFile(bb, places.all, readFrom(path), IMAGES)))] as const));
    const copied = new Map<string, CopiedFile>();
    const refused: Refusal[] = [];
    for (const [path, one] of each) {
      if ("reason" in one) refused.push(one);
      else copied.set(path, one);
    }
    return refused.length > 0 ? { refused } : { copied };
  };
}

export function refusedText(refused: readonly Refusal[]): string {
  if (refused.length === 0) return "";
  return `\n\nNot attached, and recorded without ${refused.length === 1 ? "it" : "them"}:\n${refused.map(({ path, reason }) => `- ${path}: ${reason}`).join("\n")}`;
}

type Place = { hostId: string; root: string };

type Places = { all: readonly Place[]; storage: Place };

const givenPath = (path: string, file: CopiedFile | Refusal): CopiedFile | Refusal => ("reason" in file ? { ...file, path } : file);

const OVER_COUNT = `it is past the ${MAX_ATTACHMENTS}-file cap; attach the ${MAX_ATTACHMENTS} that matter most.`;

async function placesOf(bb: CopyInBb, threadId: string): Promise<Places> {
  const [thread, location] = await Promise.all([listedThreads(bb, [threadId]).then((threads) => threads.get(threadId)), bb.sdk.threads.storageLocation({ threadId })]);
  const environment = thread?.environmentId == null ? null : await bb.sdk.environments.get({ environmentId: thread.environmentId });
  const workspace = environment?.path == null ? [] : [{ hostId: environment.hostId, root: environment.path }];
  const storage = { hostId: location.hostId, root: location.storageRootPath };
  return { all: [...workspace, storage], storage };
}

type Kind = { takes(type: AttachmentType): boolean; refusal: string };

const ATTACHMENTS: Kind = { takes: () => true, refusal: `its type isn't one the plugin keeps (${ATTACHMENT_LIMITS}); convert it, as a screenshot to .png or a recording to .mp4.` };
const IMAGES: Kind = { takes: (type) => isImage({ type }), refusal: "it isn't a PNG, JPEG, WebP or GIF (by its extension: .png, .jpg, .jpeg, .webp or .gif); convert it, as a capture to .png." };

function asDrawn(path: string, file: CopiedFile | Refusal): CopiedFile | Refusal {
  if ("reason" in file) return file;
  const type = imageTypeOf(file.bytes);
  if (type === null) return { path, reason: "its bytes aren't a PNG, JPEG, WebP or GIF image, whatever its name says, as an error page saved as .png would be; save the image itself." };
  return { ...file, type };
}

async function copyOne(bb: CopyInBb, places: readonly Place[], { path, about: given }: GivenAttachment): Promise<CopiedAttachment | Refusal> {
  const about = aboutSchema.safeParse(given);
  if (!about.success) return { path, reason: "its about line must be one line of 1 to 160 characters." };
  const file = await copyFile(bb, places, path, ATTACHMENTS);
  return "reason" in file ? file : { ...file, about: about.data, size: file.bytes.byteLength };
}

async function copyFile(bb: CopyInBb, places: readonly Place[], path: string, kind: Kind): Promise<CopiedFile | Refusal> {
  const name = basename(path);
  const type = attachmentType(name);
  if (type === null || !kind.takes(type)) return { path, reason: kind.refusal };
  const place = placeOf(places, path);
  if (place === null) return { path, reason: `it isn't in your environment; save it under ${places.map(({ root }) => root).join(" or ")}, and pass its absolute path.` };
  const read = await bb.sdk.files.read({ hostId: place.hostId, rootPath: place.root, path }).catch((error: unknown) => ({ failed: messageOf(error) }));
  if ("failed" in read) return { path, reason: `it couldn't be read (${read.failed}).` };
  const bytes = Buffer.from(read.content, read.contentEncoding);
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) return { path, reason: `it is over the ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB cap for one file; trim or compress it.` };
  if (bytes.byteLength === 0) return { path, reason: "it is empty." };
  return { id: attachmentIdSchema.parse(randomUUID()), name, type, bytes };
}

function placeOf(places: readonly Place[], path: string): Place | null {
  if (!isAbsolute(path)) return null;
  return places.find(({ root }) => isInside(root, path)) ?? null;
}

const isInside = (root: string, path: string): boolean => {
  const within = relative(root, path);
  return within !== "" && within !== ".." && !within.startsWith("../") && !isAbsolute(within);
};
