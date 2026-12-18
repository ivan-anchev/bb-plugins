// What a manager did, as the user meets it: the messages they get and what they read of each at a
// glance, the pushes, the wakes, and the crew_reply calls behind a chat's messages. One shape for
// both kinds of manager, so noise.ts measures them the same way. Pure.
import { toString } from "mdast-util-to-string";
import { parsedMarkdown } from "../../src/model/markdown.ts";
import type { By, Reply, Said, Turn } from "./turns.ts";

/** A batch of news as its message draws it: its updates, its rows (one per subject, each dated), and how many rows show as current an update a later one on their subject replaced. */
export type Batch = { updates: number; rows: number; replacedShown: number };

/** What a chat message is, as the plugin reads it back: an answer to the user, news (a batch, or one update), or not the plugin's notes at all. */
export type Shown = { kind: "answer" } | { kind: "news"; batch: Batch } | { kind: "other" };

/** A message the user gets: when, whether it answers them, what they read of it at a glance (characters), and the batch it carries. */
export type Message = { at: number; prompted: boolean; glance: number; batch: Batch | null };

export type Activity = {
  kind: "one-thread" | "chat";
  /** Every turn the user would see go by, of the chat and its work thread: when, and who started it. */
  turns: readonly { at: number; by: By }[];
  /** How many turns of the manager's model each started. */
  started: Record<By, number>;
  messages: readonly Message[];
  /** Each wake, and whether the user got anything from it. */
  wakes: readonly { at: number; spoke: boolean }[];
  /** When each push went: a message that reached the user while they were away. */
  pushes: readonly number[];
  /** Turns that showed more than one message. */
  narratedTurns: number;
  /** Every crew_reply call, by the turn that made it. */
  calls: readonly { turn: number; reply: Reply }[];
};

/**
 * A manager with no chat: every message its own thread shows. A turn's messages are one message,
 * read whole, as written; each one a wake or an agent brought is unprompted, and a push.
 */
export function oneThreadActivity(turns: readonly Turn[]): Activity {
  const spoken = turns.filter(({ messages }) => messages.length > 0);
  const messages = spoken.map(({ at, by, messages: said }) => ({ at, prompted: by === "user", glance: said.map(({ text }) => text).join("\n\n").length, batch: null }));
  return {
    kind: "one-thread",
    turns,
    started: startedBy(turns),
    messages,
    wakes: turns.filter(({ by }) => by === "wake").map(({ at, messages: said }) => ({ at, spoke: said.length > 0 })),
    pushes: messages.filter(({ prompted }) => !prompted).map(({ at }) => at),
    narratedTurns: turns.filter(({ messages: said }) => said.length > 1).length,
    calls: [],
  };
}

/**
 * A manager with a chat: the chat's messages, read at a glance by their first paragraph, and its
 * work thread's wakes and crew_reply calls. A wake spoke when a call of its was accepted; a push is
 * news sent at once, outside the user's turn. `shown` reads a message back as the plugin draws it.
 */
export function chatActivity(chat: readonly Turn[], work: readonly Turn[], shown: (message: Said) => Shown): Activity {
  const messages = chat.flatMap(({ by, messages: said }) => said.map((message) => messageOf(message, by, shown(message))));
  const wakeTurns = work.filter(({ by }) => by !== "user");
  return {
    kind: "chat",
    turns: [...chat, ...work],
    started: startedBy(work),
    messages,
    wakes: work.filter(({ by }) => by === "wake").map(({ at, replies }) => ({ at, spoke: replies.some(isAccepted) })),
    pushes: wakeTurns.flatMap(({ at, replies }) => replies.filter(({ outcome }) => outcome === "sent").map(() => at)),
    narratedTurns: chat.filter(({ messages: said }) => said.length > 1).length,
    calls: work.flatMap(({ seq, replies }) => replies.map((reply) => ({ turn: seq, reply }))),
  };
}

/** What a reader takes in of a chat message at a glance: its first paragraph as shown, the directive that draws its rows and details left out, as bb's push reads it. */
export function firstParagraph(markdown: string): string {
  const [lead] = parsedMarkdown(markdown.replace(DIRECTIVE_LINE, "")).children;
  return lead === undefined ? "" : toString(lead);
}

export const isAccepted = ({ outcome }: Reply): boolean => outcome !== "refused";

// ------------------------------------------------------------------ layer 2

const startedBy = (turns: readonly Turn[]): Record<By, number> => ({
  user: turns.filter(({ by }) => by === "user").length,
  wake: turns.filter(({ by }) => by === "wake").length,
  agent: turns.filter(({ by }) => by === "agent").length,
});

/** A leaf directive on a line of its own, as `::rm-notes{ids="…"}`. */
const DIRECTIVE_LINE = /^::[a-z][a-z-]*\{[^\n]*\}[ \t]*$/gmu;

/** A chat message, prompted when the plugin reads it as an answer, or, for a line of the plugin's own, when the user's turn showed it. */
function messageOf({ at, text }: Said, by: By, read: Shown): Message {
  const prompted = read.kind === "answer" || (read.kind === "other" && by === "user");
  return { at, prompted, glance: firstParagraph(text).length, batch: read.kind === "news" ? read.batch : null };
}
