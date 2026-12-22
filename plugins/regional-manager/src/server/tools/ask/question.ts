import type { CopiedFile } from "../../../model/attachment.ts";
import { labelsOf, quotedLabels, type NewDecision, type Option } from "../../../model/decision.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { keptImages, type CopyImages } from "../../attachments/kept-images.ts";

export type Asked = Pick<NewDecision, "question" | "context" | "details" | "options" | "recommended">;

const QUESTION_IMAGES = { max: 6, scope: "one question", counted: "its context, details and options' details together", others: "refuse", relativePaths: "refuse" } as const;

export function recommendedRefusal(tool: string, options: readonly Option[], recommended: string | null): string | null {
  if (recommended === null || labelsOf(options).includes(recommended)) return null;
  if (options.length === 0) return `${tool} is refused: recommended "${recommended}" names no option, and the question offers none. Give options, or leave recommended out.`;
  return `${tool} is refused: recommended "${recommended}" is not one of the options, ${quotedLabels(options)}. Give one of them as written, or leave recommended out.`;
}

export async function withKeptImages(copy: CopyImages, threadId: string, managerId: CoordinatorId, tool: string, asked: Asked): Promise<{ asked: Asked; files: CopiedFile[] } | { refused: string }> {
  const images = await keptImages(copy, threadId, managerId, [asked.context, asked.details, ...asked.options.map((option) => option.details)], QUESTION_IMAGES);
  if ("refused" in images) return { refused: `${tool} is refused and nothing was asked: an image in it can't be shown.\n${images.refused}` };
  const kept = (text: string | null) => (text === null ? null : images.kept(text));
  return {
    asked: { ...asked, context: kept(asked.context), details: kept(asked.details), options: asked.options.map((option) => ({ ...option, details: kept(option.details) })) },
    files: images.files,
  };
}
