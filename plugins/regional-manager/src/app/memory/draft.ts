import { z } from "zod";
import { memoryFileSchema, memoryVersionSchema, type MemoryFile, type MemorySnapshot, type MemoryText, type MemoryVersion, type WriteOutcome } from "../../model/memory-file.ts";
import type { CoordinatorId } from "../../model/role.ts";

const draftSchema = z.object({ text: z.string(), base: memoryVersionSchema });
export type Draft = z.infer<typeof draftSchema>;

export const draftsSchema = z.partialRecord(memoryFileSchema, draftSchema);
type Drafts = z.infer<typeof draftsSchema>;

export const draftsKeyOf = (coordinatorId: CoordinatorId): string => `coordinator-memory-drafts:${coordinatorId}`;

export function withDraft(drafts: Drafts | null, file: MemoryFile, draft: Draft | null): Drafts | null {
  const next = { ...drafts, [file]: draft ?? undefined };
  return Object.values(next).some((kept) => kept !== undefined) ? next : null;
}

export type SaveState = {
  saving: boolean;
  written: Written | null;
  failure: string | null;
};

export type FileEdit = SaveState & { draft: Draft | null };

type Written = { file: MemorySnapshot; saved: boolean };

export type Save = { draft: Draft; base: MemoryVersion };

export type EditorState =
  | { kind: "clean"; text: string }
  | { kind: "edited"; draft: Draft }
  | { kind: "conflict"; draft: Draft; newer: MemoryText | null };

export const NO_SAVE: SaveState = { saving: false, written: null, failure: null };

const versionOf = (file: MemoryText | null): MemoryVersion => file?.version ?? null;

export function fileNow(read: MemorySnapshot, save: SaveState): MemorySnapshot {
  return save.written !== null && save.written.file.revision > read.revision ? save.written.file : read;
}

export function isSaved(file: MemorySnapshot, save: SaveState): boolean {
  return save.written?.saved === true && save.written.file.revision === file.revision;
}

export function editorState(file: MemoryText | null, draft: Draft | null): EditorState {
  if (draft === null) return { kind: "clean", text: file?.content ?? "" };
  return draft.base === versionOf(file) ? { kind: "edited", draft } : { kind: "conflict", draft, newer: file };
}

export function typed(text: string, file: MemoryText | null, draft: Draft | null): Draft | null {
  if (text === (file?.content ?? "")) return null;
  return { text, base: draft === null ? versionOf(file) : draft.base };
}

export function saveOf(read: MemorySnapshot, edit: FileEdit): Save | null {
  if (edit.saving) return null;
  const state = editorState(fileNow(read, edit).text, edit.draft);
  if (state.kind === "clean") return null;
  return { draft: state.draft, base: saveBase(state) };
}

export function settled(save: Save, outcome: WriteOutcome): SaveState {
  switch (outcome.outcome) {
    case "saved":
      return { saving: false, written: { file: { text: { content: save.draft.text, version: outcome.version }, revision: outcome.revision }, saved: true }, failure: null };
    case "conflict":
      return { saving: false, written: { file: outcome.current, saved: false }, failure: null };
    default:
      return outcome satisfies never;
  }
}

export const draftAfter = (draft: Draft | null, save: Save, outcome: WriteOutcome): Draft | null =>
  outcome.outcome === "saved" && draft?.text === save.draft.text ? null : draft;

function saveBase(state: Exclude<EditorState, { kind: "clean" }>): MemoryVersion {
  return state.kind === "conflict" ? versionOf(state.newer) : state.draft.base;
}
