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
import { MAX_DETAILS, MAX_SUMMARY, parsedLine, parsedWritten, type News, type Written } from "../../../model/chat/note.ts";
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

type Deps = { store: Pick<Store, "roleOfThread">; relay: Pick<Relay, "reply" | "tried">; copyImages: CopyImages };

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
        .describe(`What the user reads: the result and its main caveat, in at most ${MAX_SUMMARY} characters as shown (a link counts by its words). One paragraph; issue links, bold and code are fine.`),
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
      now: z
        .boolean()
        .optional()
        .describe("News only (a reply on a wake): true when the user must act, or something failed. It goes out at once with a push, carrying any news that waits; other news waits until the user has read your last."),
      unreadSummary: z
        .string()
        .trim()
        .min(1, "unreadSummary is empty: leave it out, or write it.")
        .optional()
        .describe(`News only: your one line over all the news the user hasn't read, this note included, in at most ${MAX_SUMMARY} characters as shown, what needs them first. It leads the message they go out in together, and is its push. Needed only while other news of yours waits, which this goes out with; the refusal says when, and lists it.`),
    }),
    execute: forManager(store, REPLY, async (id, { summary, details, visual, now, unreadSummary }, { threadId }) => {
      const written = { summary, visual: visual ?? null, details: details ?? null };
      const note = parsedWritten(written);
      if ("refused" in note) return refused(id, written, `${REPLY} is refused, and nothing was sent:\n${note.refused}`);
      const line = unreadSummary === undefined ? null : parsedLine(unreadSummary, "unreadSummary");
      if (line !== null && typeof line !== "string") return refused(id, written, `${REPLY} is refused, and nothing was sent:\n${line.refused}`);
      const images = await keptImages(copyImages, threadId, id, [note.visual, note.details], NOTE_IMAGES);
      if ("refused" in images) return refused(id, written, `${REPLY} is refused, and nothing was sent: an image in it can't be shown.\n${images.refused}`);
      const kept = { summary, visual: note.visual === null ? null : images.kept(note.visual), details: note.details === null ? null : images.kept(note.details) };
      const said = await relay.reply(id, kept, { now: now === true, unreadSummary: line, files: images.files });
      switch (said.kind) {
        case "posted":
          return `Posted in the user's chat. ${DONE}${unreadOf(said.unread)}`;
        case "sent":
          return `Sent to the user's chat. ${DONE}${unreadOf(said.unread)}`;
        case "kept":
          return `Kept, not sent yet: the user hasn't read your last news, or is busy with a message or question in the chat, so this waits and goes out with the rest as one message once they read the chat. Nothing more is needed from you for it. ${DONE}${unreadOf(said.unread)}`;
        case "needs-line":
          return failed(
            `${REPLY} is refused, and nothing was sent: other news of yours waits for the user, and this goes out with it as one message, led by your unreadSummary, which is also its push. Call ${REPLY} again with the same note and unreadSummary: one line of at most ${MAX_SUMMARY} characters as shown over all of it, this note included, what needs them first.${unreadOf(said.unread)}`,
          );
        case "already-said":
          return failed(`${REPLY} is refused: you already replied this turn, and the user gets one message per turn. Say the rest in your next turn if it still matters.`);
        case "no-chat":
          return failed(`${REPLY} is refused: you have no chat, so the user reads you in this thread. Write your reply here, as your turn's final text.`);
        case "not-open":
          return failed(`${REPLY} is refused: your chat is still opening, and couldn't show the message yet. Call ${REPLY} again in a moment with the same note.`);
        default:
          return said satisfies never;
      }
    }),
  });

  /** The refusal `why`, once the relay remembers what the manager tried to send for its turn's fallback. */
  async function refused(id: CoordinatorId, written: Written, why: string) {
    await relay.tried(id, written);
    return failed(why);
  }
}

const DONE = "Write nothing more here, and finish only your bookkeeping.";

/** What the user hasn't read of the manager's news, so a later wake doesn't say it again; nothing when they have read it all. */
const unreadOf = ({ sent, waiting }: Unread): string =>
  sent.length + waiting.length === 0 ? "" : `\n\nThe user hasn't read these of yours yet, oldest first; don't say them again:\n${[...sent.map(listed("sent")), ...waiting.map(listed("kept"))].join("\n")}`;
const listed = (how: "sent" | "kept") => (note: News): string => `- ${how}${note.urgency === "now" ? ", now" : ""}: ${note.summary}`;

const DESCRIPTION = `Send the user a message in their chat: the only way your words reach them, since they never see this thread. One call per turn, with everything in it, once you have it: a second is refused. After it, write nothing: nobody reads text here. To say nothing, end the turn with crew_end_turn.
The user reads summary, and opens details only if they want them, so summary carries the result: what changed for them, the verdict and its main caveat, in at most ${MAX_SUMMARY} characters as shown, one paragraph. details hold the rest, with everything the chat draws; a picture that is itself the answer goes in visual, shown open. A call that breaks these is refused with what to move where, and nothing is sent: send it again, fixed.
An image in visual or details given by a local path (absolute, or relative to your thread storage), a PNG, JPEG, WebP or GIF of up to 10 MB in your environment or thread storage, is copied in as you send, at most ${NOTE_IMAGES.max} in one reply, so it shows once the file is gone; a web address is shown as written.`;
