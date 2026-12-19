// crew_reply: the only way a manager with a chat speaks to the user. Offered to every manager, so a
// chat turned on mid-session needs no new session; a manager with no chat is refused it, since its
// own thread is where the user reads it. The manager writes the note whole (model/chat/note.ts): a
// summary the user reads at a glance, one picture shown open, and details folded. The plugin writes
// none of its words: it checks them, refusing what won't show as written with what to move where,
// copies in the images they show, and the relay posts it: an answer to the user's message at once,
// and news from a wake when it is due (reply/news.ts), unless the manager marks it now. A refused
// note is remembered for its turn: if that turn ends with no reply accepted, the relay's fallback
// posts it, folded, not the turn's last words.
import { z } from "zod";
import { MAX_DETAILS, MAX_SUMMARY, SUMMARY_AIM, parsedLine, parsedWritten, type Written } from "../../../model/chat/note.ts";
import { unreadList } from "../../../model/chat/news/batch.ts";
import { MAX_SUBJECT_WORDS, parsedSubject, type Subject } from "../../../model/chat/news/subject.ts";
import type { Unread } from "./news.ts";
import type { CoordinatorId } from "../../../model/role.ts";
import { keptImages, type CopyImages } from "../../attachments/kept-images.ts";
import type { Store } from "../../store/store.ts";
import { failed, forManager, type ToolsBb } from "../../tools/tool-kit.ts";
import type { Relay } from "../relay.ts";

export const REPLY = "crew_reply";

/**
 * The most local images one note copies in, in its visual and details together, a path that isn't
 * absolute read from this thread's storage, as bb's Markdown resolves it; a web or data: image is
 * kept as written, for bb to draw.
 */
const NOTE_IMAGES = { max: 12, scope: "one reply", counted: "its visual and details together", others: "keep", relativePaths: "thread-storage" } as const;

/** Details kept exactly as written, which must show something. why not trimmed: an indented code block at their start would lose its indent and become a paragraph. */
const written = (field: string) => z.string().refine((text) => text.trim() !== "", `${field} is empty: leave it out, or write it.`);

type Deps = { store: Pick<Store, "roleOfThread" | "issue">; relay: Pick<Relay, "reply" | "tried">; copyImages: CopyImages };

export function registerReplyTool(bb: ToolsBb, { store, relay, copyImages }: Deps): void {
  bb.agents.registerTool({
    name: REPLY,
    description: DESCRIPTION,
    presentation: { label: { pending: "Replying to the user", completed: "Replied to the user" }, icon: { glyph: "MessageCircle" } },
    parameters: z.object({
      // why no length here: parsedWritten refuses a summary too long to show, or as written, and the call is then remembered for its turn's fallback, which a schema refusal never reaches.
      summary: z
        .string()
        .trim()
        .min(1)
        .describe(`What the user reads: the result and its main caveat, in about ${SUMMARY_AIM} characters; ${MAX_SUMMARY} as shown is the limit, not the aim (a link counts by its words). One paragraph, in which issue links, bold and code are fine.`),
      details: written("details")
        .optional()
        .describe(
          `Everything else, folded under the summary until the user opens it: reasoning, options, lists, tables, \`\`\`mermaid diagrams, images as ![what it shows](/absolute/path.png), inline-vis pages as a fence or a file in your thread storage, and issue links. Markdown of up to ${MAX_DETAILS.toLocaleString("en")} characters, drawn as the chat draws a message, files resolved from this thread. Leave it out when the summary says it all.`,
        ),
      // why trimmed, unlike details: a visual is one picture, never code, so what parsedWritten checks is what draws; four leading spaces would draw it as code.
      visual: z
        .string()
        .trim()
        .min(1, "visual is empty: leave it out, or write it.")
        .optional()
        .describe('One picture shown open under the summary, only when a picture is the answer: a ```mermaid or ```inline-vis block, an ::inline-vis{source="thread-storage" file="…"} directive, or one image as ![what it shows](/absolute/path.png).'),
      about: z
        .string()
        .trim()
        .min(1, "about is empty: leave it out, or write it.")
        .optional()
        .describe(`News only (a reply on a wake): what it is about, which folds your updates on it into one row of the chat, the latest shown and the ones it replaced under Earlier. One of your issues by its id, such as BBP-12, which shows as its live status, or a short name when no issue fits, such as the release (at most ${MAX_SUBJECT_WORDS} characters). When something you said changes, write the new state under the same about instead of a correction.`),
      now: z
        .boolean()
        .optional()
        .describe("News only (a reply on a wake): true when the user must act, or something failed that nobody is already fixing. It goes out at once with a push, carrying any news that waits, unless a message of the user's waits on your answer: then it goes out as that answer closes. Other news waits until the user has read your last."),
      unreadSummary: z
        .string()
        .trim()
        .min(1, "unreadSummary is empty: leave it out, or write it.")
        .optional()
        .describe(`News only, needed while the user has news of yours unread: your one line over the updates that go out together, this one and the ones that wait: the result and its main caveat, the most urgent first, in about ${SUMMARY_AIM} characters; ${MAX_SUMMARY} as shown is the limit, not the aim. ${LINE_LEADS} Leave out updates already sent: the user sees them above it. Over updates that wait with this one, not your summary again: that is refused. A call that needs it is refused with the list to cover.`),
    }),
    execute: forManager(store, REPLY, async (id, { summary, details, visual, about, now, unreadSummary }, { threadId }) => {
      const written = { summary, visual: visual ?? null, details: details ?? null };
      const note = parsedWritten(written);
      if ("refused" in note) return refused(id, written, `${REPLY} is refused, and nothing was sent:\n${note.refused}`);
      const subject = about === undefined ? null : subjectOnBoard(id, about);
      if (subject !== null && "refused" in subject) return refused(id, written, `${REPLY} is refused, and nothing was sent:\n${subject.refused}`);
      const line = unreadSummary === undefined ? null : parsedLine(unreadSummary, "unreadSummary");
      if (line !== null && typeof line !== "string") return refused(id, written, `${REPLY} is refused, and nothing was sent:\n${line.refused}`);
      const images = await keptImages(copyImages, threadId, id, [note.visual, note.details], NOTE_IMAGES);
      if ("refused" in images) return refused(id, written, `${REPLY} is refused, and nothing was sent: an image in it can't be shown.\n${images.refused}`);
      const kept = { summary, visual: note.visual === null ? null : images.kept(note.visual), details: note.details === null ? null : images.kept(note.details) };
      const said = await relay.reply(id, kept, { now: now === true, about: subject, unreadSummary: line, files: images.files });
      switch (said.kind) {
        case "posted":
          return `Posted in the user's chat. ${DONE}${unreadOf(said.unread)}`;
        case "sent":
          return `Sent to the user's chat. ${DONE}${unreadOf(said.unread)}`;
        case "kept":
          return `Kept, not sent yet: the user hasn't read your last news, or is busy with a message or question in the chat, so this waits and goes out with the rest as one message once they read the chat. Nothing more is needed from you for it. ${DONE}${unreadOf(said.unread)}`;
        case "needs-line":
          return failed(`${REPLY} is refused, and nothing was sent: ${LINE_REFUSALS[said.why]} The user has news of yours unread, so this update goes out together with the updates that wait, or waits for their read itself. unreadSummary is your one line over the updates that go out together, this one and the waiting ones, most urgent first. ${LINE_LEADS} Call ${REPLY} again with the same note and an unreadSummary of at most ${MAX_SUMMARY} characters as shown, leaving out what was sent already.${unreadOf(said.unread)}`);
        case "already-said":
          return failed(`${REPLY} is refused: you already replied this turn, and the user gets one message per turn. Say the rest in your next turn if it still matters.`);
        case "no-chat":
          return failed(`${REPLY} is refused: you have no chat, so the user reads you in this thread. Write your reply here, as your turn's final text.`);
        case "not-open":
          return failed(`${REPLY} is refused, and nothing was sent: your chat hasn't opened yet, so it couldn't show the message. Call ${REPLY} again in a minute with the same note.`);
        default:
          return said satisfies never;
      }
    }),
  });

  /** The subject `about` names, or why it is refused: an issue must be on the manager's board, so a typo can't split a subject into two rows. */
  function subjectOnBoard(id: CoordinatorId, about: string): Subject | { refused: string } {
    const subject = parsedSubject(about);
    if ("refused" in subject || subject.kind === "words" || store.issue(id, subject.issueId) !== null) return subject;
    return { refused: `about names ${subject.issueId}, which isn't on your board. Name one of your issues by its id, or give what it is about a short name.` };
  }

  /** The refusal `why`, once the relay remembers what the manager tried to send for its turn's fallback. */
  async function refused(id: CoordinatorId, written: Written, why: string) {
    await relay.tried(id, written);
    return failed(why);
  }
}

const DONE = "Write nothing more here, and finish only your bookkeeping.";

/**
 * Which message an unreadSummary leads, as news/batch.ts composes it. why the manager writes one it
 * may not lead: it can't know which updates will join this one before they go out.
 */
const LINE_LEADS = "It leads the message only when several updates go out together in a message of their own, with no question's pointer among them, and is then its push, the only words the user's phone shows. A lone update leads with its own summary, a pointer with its question, and your answer to the user's next message, when it carries them, with that answer's summary.";

/** Why a note's line over the news it goes out with is refused. */
const LINE_REFUSALS = {
  missing: "it has no unreadSummary.",
  echo: "its unreadSummary is its summary again, so the push would name none of the other updates it goes out with.",
} as const;

/** What the user hasn't read of the manager's news, a line per subject, so a later wake doesn't say it again and its line covers what waits; nothing when they have read it all. */
const unreadOf = (unread: Unread): string => {
  const lines = unreadList(unread);
  return lines.length === 0 ? "" : `\n\nThe user hasn't read these of yours yet, a line per subject with its latest update, oldest first; don't say them again:\n${lines.join("\n")}`;
};

const DESCRIPTION = `With a chat, send the user a message in it: the only way your words reach them, since nothing you write in your thread reaches the chat. One call per turn, with everything in it, once you have it: a second is refused. After it, write nothing more. To say nothing, end the turn with crew_end_turn. Without a chat, the user reads your thread, so write to them there: this call is refused.
The user reads summary, and opens details only if they want them, so summary carries what changed for them: the result and its main caveat, in about ${SUMMARY_AIM} characters; ${MAX_SUMMARY} as shown is the limit, not the aim. details hold the rest, with everything the chat draws; a picture that is itself the answer goes in visual, shown open. A call that breaks these is refused with what to move where, and nothing is sent: send it again, fixed.
An image in visual or details given by a local path (absolute, or relative to your thread storage), a PNG, JPEG, WebP or GIF of up to 10 MB in your environment or thread storage, is copied in as you send, at most ${NOTE_IMAGES.max} in one reply, so it shows once the file is gone; a web address is shown as written.`;
