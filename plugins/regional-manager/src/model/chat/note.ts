// A note: one message a manager with a chat writes to the user, whole, through crew_reply. Every word
// in it is the manager's. Its summary is what the user reads: a glance, short enough to be the whole
// push and the sidebar's line. Its visual is one picture shown open under it. Its details are
// everything else, as long and as rich as bb's chat draws, folded until the user opens them.
// Pure: checking what the manager wrote, and the Markdown the chat shows for it.
import type { Nodes, Root, RootContent } from "mdast";
import { toMarkdown } from "mdast-util-to-markdown";
import { toString } from "mdast-util-to-string";
import { z } from "zod";
import { countedLength, parsedMarkdown, sourceOf } from "../markdown.ts";
import { clipped, headline } from "../one-line.ts";
import type { CoordinatorId } from "../role.ts";

/** The most a summary shows, as the push plugin counts it: links by their words, no Markdown marks. why 180: bb's push cuts its body at 180, so the whole summary is the push. */
export const MAX_SUMMARY = 180;
/** A details' limit: a research report's (handoff-tool.ts), so nothing a manager writes today has to be cut. */
export const MAX_DETAILS = 20_000;

/** A note's id: the key its chat message is emitted under, minted by the plugin as the note is kept. */
export const noteIdSchema = z.string().regex(/^reply-[0-9a-f-]{36}$/u).brand("NoteId");
export type NoteId = z.infer<typeof noteIdSchema>;

/** What the manager wrote: its summary, and its picture and details (null: none). */
export type Written = { summary: string; visual: string | null; details: string | null };

/** A note as the plugin keeps it: what its manager wrote, each image pointed at the plugin's copy. */
export type Note = Written & { id: NoteId; coordinatorId: CoordinatorId };

/**
 * The note as written, or why it is refused, a line per problem, each saying what to move where.
 * `summaryField`: what the tool calls the summary: crew_reply's summary, or crew_ask_user's context.
 */
export function parsedWritten(written: Written, summaryField: SummaryField = "summary"): Written | { refused: string } {
  const problems = [summaryProblem(written.summary, summaryField), written.visual === null ? null : visualProblem(written.visual), written.details === null ? null : detailsProblem(written.details)].filter((problem) => problem !== null);
  return problems.length === 0 ? written : { refused: problems.join("\n") };
}

/**
 * The chat message's Markdown: the summary as its first paragraph, then, when there is more, the
 * directive line the plugin's app draws as the picture and the Details row (app/chat/notes.tsx).
 * why the summary stays plain Markdown: bb's push and Activity Sidebar's line read the message's first paragraph.
 */
export const messageMarkdown = (id: NoteId, { summary, visual, details }: Written): string => (visual === null && details === null ? summary : `${summary}\n\n::${NOTES_DIRECTIVE}{ids="${id}"}`);

/** The directive's name, bb's messageDirective id for the plugin's notes. */
export const NOTES_DIRECTIVE = "rm-notes";

/** The ids a notes directive names, as its attribute holds them; none that isn't a note's. */
export const idsOfDirective = (ids: string | undefined): NoteId[] => (ids ?? "").split(",").flatMap((id) => noteIdSchema.safeParse(id.trim()).data ?? []);

/**
 * The one note the plugin makes of the manager's words: a user's turn that ended with no reply
 * (relay.ts's fallback). Its summary is their lead sentence, and its details all of the words when
 * they hold more. why the plugin splits here and nowhere else: no call means no summary was written,
 * and posting the words whole is the wall a note replaces. The split adds no word of the plugin's.
 */
export const fallbackNote = (words: string): Written => withDetails(leadSentence(words), words);

/**
 * A note the manager wrote that won't show as written, as the plugin posts it: a crew_reply refused
 * in a turn that ended with no reply accepted, or a question's context asked before the chat took
 * one line. Its summary is the lead sentence of the one written, and under Details are its summary,
 * visual and details together, as written.
 */
export const noteOfRefused = ({ summary, visual, details }: Written): Written =>
  withDetails(leadSentence(summary), [summary, visual, details].filter((part) => part !== null).join("\n\n"));

/** Minutes the details take to read, at 230 words a minute, at least 1: the plugin's only words on the Details row. */
export const readingMinutes = (details: string): number => Math.max(1, Math.round(wordCount(parsedMarkdown(details)) / WORDS_A_MINUTE));

// ------------------------------------------------------------------ layer 2

/** `summary` with `words` folded under it, unless it already shows them whole: they are one paragraph, and it is all of it. */
const withDetails = (summary: string, words: string): Written => ({
  summary,
  visual: null,
  details: isOneParagraph(parsedMarkdown(words)) && summary === clipped(words, Number.POSITIVE_INFINITY) ? null : words,
});

/**
 * The first sentence of the words' lead block (their first paragraph, else their first block), on
 * one line, as written when it passes as a summary; else its words as a reader sees them, cut to
 * the summary's limit, escaped so they draw as one plain paragraph.
 */
function leadSentence(words: string): string {
  const blocks = parsedMarkdown(words).children;
  const lead = blocks.find((block) => block.type === "paragraph") ?? blocks[0];
  if (lead === undefined) return clipped(words, MAX_SUMMARY);
  const { start, end } = sourceOf(lead);
  const sentence = headline(words.slice(start, end), Number.POSITIVE_INFINITY);
  return summaryProblem(sentence, "summary") === null ? sentence : plainParagraph(headline(readerText(lead), MAX_SUMMARY));
}

/** What a reader sees of a block, a line per block inside it. why not toString alone: it runs a list's items and a table's cells together. */
const readerText = (node: Nodes): string => ("children" in node && !PHRASING_PARENTS.includes(node.type) ? node.children.map(readerText).join("\n") : toString(node));
const PHRASING_PARENTS = ["paragraph", "heading", "tableCell", "link", "linkReference", "emphasis", "strong", "delete"];

/** `text` as Markdown that draws as exactly that text, one paragraph: a leading "#" or "1." would start a heading or a list. */
const plainParagraph = (text: string): string => toMarkdown({ type: "paragraph", children: [{ type: "text", value: text }] }).trim();

const WORDS_A_MINUTE = 230;

/** What a reader sees of `markdown`: link and image words, not their addresses, and no Markdown marks. */
const visibleText = (markdown: string): string => toString(parsedMarkdown(markdown));

/** What a tool calls a note's summary. */
type SummaryField = keyof typeof SUMMARY_WORDS;

/** How each tool's refusal names what its summary holds, and what goes elsewhere. */
const SUMMARY_WORDS = {
  summary: { keep: "Keep the result and its main caveat", elsewhere: "Lists, headings, tables, diagrams and pages go in details; a picture goes in visual, or in details." },
  context: { keep: "Keep why you ask", elsewhere: "Lists, headings, tables, diagrams, pictures and pages go in details." },
};

function summaryProblem(summary: string, field: SummaryField): string | null {
  const words = SUMMARY_WORDS[field];
  if (!isOneParagraph(parsedMarkdown(summary)) || /^\s*::/mu.test(summary)) return `${field} is one paragraph of plain words, links, bold and code. ${words.elsewhere}`;
  const shown = visibleText(summary).length;
  // why the count and the move: the model fixes it in one call when the refusal names both.
  return shown > MAX_SUMMARY ? `${field} shows ${shown} characters; the chat shows at most ${MAX_SUMMARY}. ${words.keep}, and move the rest into details.` : null;
}

/** One picture: a ```mermaid or ```inline-vis fence, an ::inline-vis directive, or a paragraph that is only an image. */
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

/** Whether the text is one paragraph with no picture or raw HTML anywhere in it, a linked badge's image included. */
function isOneParagraph(tree: Root): boolean {
  const [only] = tree.children;
  return tree.children.length === 1 && only?.type === "paragraph" && !holds(only, (node) => node.type === "image" || node.type === "imageReference" || node.type === "html");
}

/** Whether `node` or any node under it is one `matches` takes. */
const holds = (node: Nodes, matches: (node: Nodes) => boolean): boolean => matches(node) || ("children" in node && node.children.some((child) => holds(child, matches)));

/**
 * The words a reader sees: each piece of text, code and image's alt counted apart. why apart:
 * mdast-util-to-string joins a list's items and a table's cells with nothing between them, so
 * "one", "two" would read as one word.
 */
function wordCount(node: Nodes): number {
  const own = "value" in node ? node.value : node.type === "image" ? (node.alt ?? "") : "";
  const words = own.split(/\s+/u).filter((word) => word !== "").length;
  return "children" in node ? node.children.reduce((sum, child) => sum + wordCount(child), words) : words;
}

const isPicture = (block: RootContent): boolean =>
  (block.type === "code" && PICTURE_FENCES.includes(block.lang?.toLowerCase() ?? "")) || (block.type === "paragraph" && block.children.length === 1 && block.children[0]?.type === "image");

const PICTURE_FENCES = ["mermaid", "inline-vis"];
