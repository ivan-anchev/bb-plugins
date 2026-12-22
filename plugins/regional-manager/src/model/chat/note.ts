import type { Nodes, Root, RootContent } from "mdast";
import { toMarkdown } from "mdast-util-to-markdown";
import { toString } from "mdast-util-to-string";
import { z } from "zod";
import { countedLength, inlinedReferences, parsedMarkdown } from "../markdown.ts";
import { clipped, firstSentenceEnd } from "../one-line.ts";
import type { CoordinatorId } from "../role.ts";
import type { DecisionId } from "../decision.ts";
import type { IssueSubject, Subject } from "./news/subject.ts";

export const MAX_SUMMARY = 300;
export const PUSH_SHOWN = 180;
export const SUMMARY_RULE = `the result and its main caveat, result first: a push and the sidebar show only the first ${PUSH_SHOWN} characters. ${MAX_SUMMARY} as shown is the limit.`;
const MAX_SUMMARY_SOURCE = 2_000;
export const MAX_DETAILS = 20_000;

export const noteIdSchema = z.string().regex(/^reply-[0-9a-f-]{36}$/u).brand("NoteId");
export type NoteId = z.infer<typeof noteIdSchema>;

export const newNoteId = (): NoteId => noteIdSchema.parse(`reply-${crypto.randomUUID()}`);

export type Written = { summary: string; visual: string | null; details: string | null };

export type Note = Written & { id: NoteId; coordinatorId: CoordinatorId } & (
  | { urgency: "answer" }
  | { urgency: "news" | "now"; at: number; about: Subject | null; asks: null }
  | { urgency: "now"; at: number; about: IssueSubject; asks: DecisionId }
);
export type News = Extract<Note, { urgency: "news" | "now" }>;

export function parsedWritten(written: Written, summaryField: SummaryField = "summary"): Written | { refused: string } {
  const problems = [summaryProblem(written.summary, summaryField), written.visual === null ? null : visualProblem(written.visual), written.details === null ? null : detailsProblem(written.details)].filter((problem) => problem !== null);
  return problems.length === 0 ? written : { refused: problems.join("\n") };
}

export const messageMarkdown = (id: NoteId, { summary, visual, details }: Written): string => `${summary}\n\n::${NOTES_DIRECTIVE}{ids="${id}"${visual === null && details === null ? ` ${ONLY}="${SUMMARY_ONLY}"` : ""}}`;

export const newsMarkdown = ({ id, summary }: Pick<Note, "id" | "summary">): string => `${summary}\n\n::${NOTES_DIRECTIVE}{ids="${id}"}`;

export const NOTES_DIRECTIVE = "rm-notes";
export const ONLY = "only";
export const SUMMARY_ONLY = "summary";

export const idsOfDirective = (ids: string | undefined): NoteId[] => (ids ?? "").split(",").flatMap((id) => noteIdSchema.safeParse(id.trim()).data ?? []);

export const idsInMessage = (markdown: string): NoteId[] => idsOfDirective(new RegExp(`^::${NOTES_DIRECTIVE}\\{ids="([^"]*)"`, "mu").exec(markdown)?.[1]);

export function fallbackNote(words: string): Written {
  const short = shortAnswer(words);
  return short === null ? { summary: firstShownSentence(words), visual: null, details: words } : { summary: short, visual: null, details: null };
}

export function noteOfRefused({ summary, visual, details }: Written): Written {
  const whole = [summary, visual, details].filter((part) => part !== null).join("\n\n");
  return { summary: fallbackNote(summary).summary, visual: null, details: shortAnswer(whole) === null ? whole : null };
}

export const visibleText = (markdown: string): string => toString(parsedMarkdown(markdown));

function shortAnswer(words: string): string | null {
  const inlined = inlinedReferences(words);
  return summaryProblem(inlined, "summary") === null ? inlined.trim() : null;
}

function firstShownSentence(words: string): string {
  const lead = firstShownBlock(parsedMarkdown(words));
  const shown = lead === null ? words : shownText(lead);
  const line = clipped(shown, Number.POSITIVE_INFINITY);
  return plainParagraph(clipped(line.slice(0, firstSentenceEnd(line)), PUSH_SHOWN));
}

function firstShownBlock(node: Nodes): Nodes | null {
  if (TEXT_BLOCKS.includes(node.type)) return clipped(shownText(node), Number.POSITIVE_INFINITY) === "" ? null : node;
  if (!("children" in node)) return null;
  for (const child of node.children) {
    const found = firstShownBlock(child);
    if (found !== null) return found;
  }
  return null;
}
const TEXT_BLOCKS = ["paragraph", "heading", "code", "tableCell"];

const shownText = (node: Nodes): string => {
  if (node.type === "break") return "\n";
  if (NO_WORDS.includes(node.type)) return "";
  if ("children" in node) return node.children.map(shownText).join(PHRASING_PARENTS.includes(node.type) ? "" : "\n");
  return toString(node);
};
const PHRASING_PARENTS = ["paragraph", "heading", "tableCell", "link", "linkReference", "emphasis", "strong", "delete"];
const NO_WORDS = ["image", "imageReference", "html", "definition"];

const plainParagraph = (text: string): string => toMarkdown({ type: "paragraph", children: [{ type: "text", value: text }] }).trim().replaceAll(":", "\\:");

type SummaryField = keyof typeof SUMMARY_WORDS;

const SUMMARY_WORDS = {
  summary: { lead: "the result", rest: "Keep its main caveat, and move the rest into details.", elsewhere: "Lists, headings, tables, diagrams and pages go in details; a picture goes in visual, or in details." },
  context: { lead: "why you ask", rest: "Move the rest into details.", elsewhere: "Lists, headings, tables, diagrams, pictures and pages go in details." },
};

function summaryProblem(summary: string, field: SummaryField): string | null {
  const words = SUMMARY_WORDS[field];
  if (summary.length > MAX_SUMMARY_SOURCE) return `${field} runs ${summary.length.toLocaleString("en")} characters as written; it takes at most ${MAX_SUMMARY_SOURCE.toLocaleString("en")}, links' addresses included, and the chat shows at most ${MAX_SUMMARY}. ${shorter(words)}`;
  const tree = parsedMarkdown(summary);
  if (!isOneParagraph(tree) || /^\s*::/mu.test(summary)) return `${field} is one paragraph of plain words, links, bold and code. ${words.elsewhere}`;
  if (holds(tree, (node) => node.type === "break")) return `${field} breaks its line, and the chat shows it as one line. Join the lines, or move the rest into details.`;
  const shown = visibleText(summary).length;
  return shown > MAX_SUMMARY ? `${field} shows ${shown} characters; the chat shows at most ${MAX_SUMMARY}. ${shorter(words)}` : null;
}

const shorter = ({ lead, rest }: { lead: string; rest: string }): string => `Lead with ${lead}: a push and the sidebar show only the first ${PUSH_SHOWN} characters. ${rest}`;

function visualProblem(visual: string): string | null {
  const trimmed = visual.trim();
  if (/^::inline-vis\{[^}\n]*\}$/u.test(trimmed)) return null;
  const blocks = parsedMarkdown(trimmed).children;
  const [only] = blocks;
  return blocks.length === 1 && only !== undefined && isPicture(only) ? null : "visual is one picture and nothing else: a ```mermaid or ```inline-vis block, an ::inline-vis directive, or one image as ![what it shows](/absolute/path.png). Put words in summary or details.";
}

function detailsProblem(details: string): string | null {
  const length = countedLength(details);
  return length > MAX_DETAILS ? `details run ${length} characters; they take ${MAX_DETAILS}. Put a long report in a memory file or an inline-vis page, and link it.` : null;
}

function isOneParagraph(tree: Root): boolean {
  const [only] = tree.children;
  return tree.children.length === 1 && only?.type === "paragraph" && !holds(only, (node) => node.type === "image" || node.type === "imageReference" || node.type === "html");
}

const holds = (node: Nodes, matches: (node: Nodes) => boolean): boolean => matches(node) || ("children" in node && node.children.some((child) => holds(child, matches)));

const isPicture = (block: RootContent): boolean =>
  (block.type === "code" && PICTURE_FENCES.includes(block.lang?.toLowerCase() ?? "")) || (block.type === "paragraph" && block.children.length === 1 && block.children[0]?.type === "image");

const PICTURE_FENCES = ["mermaid", "inline-vis"];
