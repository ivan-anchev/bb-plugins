// A note: one message a manager with a chat writes to the user, whole, through crew_reply. Every word
// in it is the manager's. Its summary is what the user reads: a glance, led by its result, since bb's
// push and the sidebar's line show only its start. Its visual is one picture shown open under it.
// Its details are everything else, as long and as rich as bb's chat draws, folded until the user
// opens them.
// Pure: checking what the manager wrote, and the Markdown the chat shows for it.
import type { Nodes, Root, RootContent } from "mdast";
import { toMarkdown } from "mdast-util-to-markdown";
import { toString } from "mdast-util-to-string";
import { z } from "zod";
import { countedLength, inlinedReferences, parsedMarkdown } from "../markdown.ts";
import { clipped, firstSentenceEnd } from "../one-line.ts";
import type { CoordinatorId } from "../role.ts";
import type { DecisionId } from "../decision.ts";
import type { IssueSubject, Subject } from "./news/subject.ts";

/**
 * The most a summary shows, as the push plugin counts it: links by their words, no Markdown marks.
 * why 300, past what a push shows: the user's call (2026-12-21), room for a result and its caveat;
 * the summary rule puts the result first, so the push still carries it.
 */
export const MAX_SUMMARY = 300;
/** What bb's push and Activity Sidebar's line show of a message's first paragraph: its first 180 characters. */
export const PUSH_SHOWN = 180;
/**
 * The summary rule as every surface states it: the chat rules, crew_reply's description and its
 * summary, and crew_ask_user's context in a chat. why characters, not sentences: held to a sentence
 * count, a manager packs its clauses into one with semicolons, longer, not shorter.
 */
export const SUMMARY_RULE = `the result and its main caveat, result first: a push and the sidebar show only the first ${PUSH_SHOWN} characters. ${MAX_SUMMARY} as shown is the limit.`;
/** The most source a summary takes, links' addresses and Markdown marks included: no summary within MAX_SUMMARY as shown needs more. */
const MAX_SUMMARY_SOURCE = 2_000;
/** A details' limit: a research report's (handoff-tool.ts), so nothing a manager writes today has to be cut. */
export const MAX_DETAILS = 20_000;

/** A note's id: the key its chat message is emitted under, minted by the plugin as the note is kept. */
export const noteIdSchema = z.string().regex(/^reply-[0-9a-f-]{36}$/u).brand("NoteId");
export type NoteId = z.infer<typeof noteIdSchema>;

/**
 * A new note's id, minted by the plugin as it makes the note: bb gives a tool call no id of its own.
 * why the global crypto: the app imports this module too, and a browser bundle has no node:crypto.
 */
export const newNoteId = (): NoteId => noteIdSchema.parse(`reply-${crypto.randomUUID()}`);

/** What the manager wrote: its summary, and its picture and details (null: none). */
export type Written = { summary: string; visual: string | null; details: string | null };

/**
 * A note as the plugin keeps it: what its manager wrote, each image pointed at the plugin's copy, and
 * how it reaches the chat. An answer goes out with the user's own turn and never waits: a reply to
 * their message, a turn's fallback, a question's context. News is what the manager writes on a wake,
 * at `at`: a message of its own, sent at once unless a message of the user's is being answered
 * (server/chat/reply/news.ts). It `asks` nothing. One note is the plugin's: a pointer
 * (news/pointer.ts) to a question the user was asked on one of the manager's issues, which `asks`
 * names, is now, and about that issue.
 *
 * `now` and `about` are history: from 0.61 to 0.65 the manager marked news `now` to lead a message of
 * its own, and named what it was `about` to fold it into one row with the news on that subject in a
 * message the user hadn't read. Those messages still draw their rows (server/chat/reply/history-rows.ts);
 * the manager's news written since is plain news about nothing.
 */
export type Note = Written & { id: NoteId; coordinatorId: CoordinatorId } & (
  | { urgency: "answer" }
  | { urgency: "news" | "now"; at: number; about: Subject | null; asks: null }
  | { urgency: "now"; at: number; about: IssueSubject; asks: DecisionId }
);
/** A note of news, sent or waiting. */
export type News = Extract<Note, { urgency: "news" | "now" }>;

/**
 * The note as written, or why it is refused, a line per problem, each saying what to move where.
 * `summaryField`: what the tool calls the summary: crew_reply's summary, or crew_ask_user's context.
 */
export function parsedWritten(written: Written, summaryField: SummaryField = "summary"): Written | { refused: string } {
  const problems = [summaryProblem(written.summary, summaryField), written.visual === null ? null : visualProblem(written.visual), written.details === null ? null : detailsProblem(written.details)].filter((problem) => problem !== null);
  return problems.length === 0 ? written : { refused: problems.join("\n") };
}

/**
 * The chat message's Markdown: the summary as its first paragraph, then the directive line naming
 * the note, which the plugin's app draws as the picture and the Details row (app/chat/notes.tsx), or
 * as nothing when there is no more: `only="summary"`. why the summary stays plain Markdown: bb's
 * push and Activity Sidebar's line read the message's first paragraph. why a line even for a summary
 * alone: it is what names the message's note, where Show in work thread finds the turn that wrote it.
 */
export const messageMarkdown = (id: NoteId, { summary, visual, details }: Written): string => `${summary}\n\n::${NOTES_DIRECTIVE}{ids="${id}"${visual === null && details === null ? ` ${ONLY}="${SUMMARY_ONLY}"` : ""}}`;

/**
 * A news message's Markdown: the summary as its first paragraph, then the directive line naming the
 * note, which the app draws as its time (and a pointer's issue), its picture and its Details row
 * (app/chat/notes.tsx). why the line even for a summary alone: a message of news shows when it was
 * written, as it always has.
 */
export const newsMarkdown = ({ id, summary }: Pick<Note, "id" | "summary">): string => `${summary}\n\n::${NOTES_DIRECTIVE}{ids="${id}"}`;

/** The directive's name, bb's messageDirective id for the plugin's notes. */
export const NOTES_DIRECTIVE = "rm-notes";
/** The directive's attribute, and its value, for a note that has nothing beyond its summary: the directive draws nothing. */
export const ONLY = "only";
export const SUMMARY_ONLY = "summary";

/** The ids a notes directive names, as its attribute holds them; none that isn't a note's. */
export const idsOfDirective = (ids: string | undefined): NoteId[] => (ids ?? "").split(",").flatMap((id) => noteIdSchema.safeParse(id.trim()).data ?? []);

/** The notes a chat message names, as the plugin wrote its Markdown (messageMarkdown, newsMarkdown); none: a line of the plugin's own, or no message of the plugin's. */
export const idsInMessage = (markdown: string): NoteId[] => idsOfDirective(new RegExp(`^::${NOTES_DIRECTIVE}\\{ids="([^"]*)"`, "mu").exec(markdown)?.[1]);

/**
 * The one note the plugin makes of the manager's words: a user's turn that ended with no reply
 * (relay/settle.ts's fallback). why the plugin splits here and nowhere else: no call means no summary was
 * written, and posting the words whole is the wall a note replaces. Two rules, and no third:
 * a short answer, one that passes as a summary once its references are written inline, is posted
 * as written, with no Details row; anything else leads with the first sentence of the words a reader
 * sees, as plain text, with all of the words, as written, under Details. why plain text: a sentence
 * cut out of Markdown can't be trusted to draw as the same words.
 */
export function fallbackNote(words: string): Written {
  const short = shortAnswer(words);
  return short === null ? { summary: firstShownSentence(words), visual: null, details: words } : { summary: short, visual: null, details: null };
}

/**
 * A note the manager wrote that won't show as written, as the plugin posts it: a crew_reply refused
 * in a turn that ended with no reply accepted, or a question's context asked before the chat took
 * one line. Its summary is its summary's, as fallbackNote makes it, and under Details are its
 * summary, visual and details together, as written, unless that is the short answer itself.
 */
export function noteOfRefused({ summary, visual, details }: Written): Written {
  const whole = [summary, visual, details].filter((part) => part !== null).join("\n\n");
  return { summary: fallbackNote(summary).summary, visual: null, details: shortAnswer(whole) === null ? whole : null };
}

/** What a reader sees of `markdown`: link and image words, not their addresses, and no Markdown marks. */
export const visibleText = (markdown: string): string => toString(parsedMarkdown(markdown));

// ------------------------------------------------------------------ layer 2

/** The words as a summary, their references written inline, when they pass as one (summaryProblem); null: they don't. */
function shortAnswer(words: string): string | null {
  // why checked untrimmed: four leading spaces make a code block, which trimmed would read as a paragraph.
  const inlined = inlinedReferences(words);
  return summaryProblem(inlined, "summary") === null ? inlined.trim() : null;
}

/**
 * The first sentence of the words a reader sees, in document order: of the first paragraph,
 * heading, code block or table cell that shows any, an image or raw HTML showing none; as plain
 * text, cut to what a push shows.
 */
function firstShownSentence(words: string): string {
  const lead = firstShownBlock(parsedMarkdown(words));
  const shown = lead === null ? words : shownText(lead);
  const line = clipped(shown, Number.POSITIVE_INFINITY);
  // why the push's cut, not the summary's limit: a line the plugin cuts itself can be the whole push.
  return plainParagraph(clipped(line.slice(0, firstSentenceEnd(line)), PUSH_SHOWN));
}

/** The first block, in document order, whose words a reader sees; null: none shows any. */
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

/**
 * What a reader sees of a node as words: its text and code, a line per block inside it, and a hard
 * break as the line break it draws; an image or raw HTML as none. why not toString alone: it runs a
 * list's items, a table's cells and the lines either side of a break together, and gives an image's alt.
 */
const shownText = (node: Nodes): string => {
  if (node.type === "break") return "\n";
  if (NO_WORDS.includes(node.type)) return "";
  if ("children" in node) return node.children.map(shownText).join(PHRASING_PARENTS.includes(node.type) ? "" : "\n");
  return toString(node);
};
const PHRASING_PARENTS = ["paragraph", "heading", "tableCell", "link", "linkReference", "emphasis", "strong", "delete"];
const NO_WORDS = ["image", "imageReference", "html", "definition"];

/**
 * `text` as Markdown that draws as exactly that text, one paragraph: a leading "#" or "1." would
 * start a heading or a list, and a colon a directive bb draws (`::inline-vis{…}`), so each is escaped.
 */
const plainParagraph = (text: string): string => toMarkdown({ type: "paragraph", children: [{ type: "text", value: text }] }).trim().replaceAll(":", "\\:");

/** What a tool calls a note's summary. */
type SummaryField = keyof typeof SUMMARY_WORDS;

/** How each tool's refusal names what its summary leads with, what else it keeps, and what goes elsewhere. */
const SUMMARY_WORDS = {
  summary: { lead: "the result", rest: "Keep its main caveat, and move the rest into details.", elsewhere: "Lists, headings, tables, diagrams and pages go in details; a picture goes in visual, or in details." },
  context: { lead: "why you ask", rest: "Move the rest into details.", elsewhere: "Lists, headings, tables, diagrams, pictures and pages go in details." },
};

function summaryProblem(summary: string, field: SummaryField): string | null {
  const words = SUMMARY_WORDS[field];
  // why a limit on the source too: a summary within the limit as shown never needs more, and the tool's schema no longer stops it before the call is remembered for its turn's fallback.
  if (summary.length > MAX_SUMMARY_SOURCE) return `${field} runs ${summary.length.toLocaleString("en")} characters as written; it takes at most ${MAX_SUMMARY_SOURCE.toLocaleString("en")}, links' addresses included, and the chat shows at most ${MAX_SUMMARY}. ${shorter(words)}`;
  const tree = parsedMarkdown(summary);
  if (!isOneParagraph(tree) || /^\s*::/mu.test(summary)) return `${field} is one paragraph of plain words, links, bold and code. ${words.elsewhere}`;
  if (holds(tree, (node) => node.type === "break")) return `${field} breaks its line, and the chat shows it as one line. Join the lines, or move the rest into details.`;
  const shown = visibleText(summary).length;
  // why the count and the move: the model fixes it in one call when the refusal names both.
  return shown > MAX_SUMMARY ? `${field} shows ${shown} characters; the chat shows at most ${MAX_SUMMARY}. ${shorter(words)}` : null;
}

/** How a refusal for length asks for what comes first, since a push shows less than the chat. */
const shorter = ({ lead, rest }: { lead: string; rest: string }): string => `Lead with ${lead}: a push and the sidebar show only the first ${PUSH_SHOWN} characters. ${rest}`;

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

const isPicture = (block: RootContent): boolean =>
  (block.type === "code" && PICTURE_FENCES.includes(block.lang?.toLowerCase() ?? "")) || (block.type === "paragraph" && block.children.length === 1 && block.children[0]?.type === "image");

const PICTURE_FENCES = ["mermaid", "inline-vis"];
