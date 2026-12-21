// What a manager did, as the user meets it: the messages they get and what they read of each at a
// glance, the pushes, the wakes, and the crew_reply calls behind a chat's messages. One shape for
// both kinds of manager, so noise.ts measures them the same way. Pure.
import { toString } from "mdast-util-to-string";
import { parsedMarkdown } from "../../src/model/markdown.ts";
import type { By, Reply, Said, Turn } from "./turns.ts";

/** A batch of news as its message draws it: its updates, its rows (one per subject, each dated), and how many rows show as current an update a later one on their subject replaced. */
export type Batch = { updates: number; rows: number; replacedShown: number };

/**
 * What a chat message is, as the plugin keeps its notes: one note that isn't news (an answer, or a
 * question's context); an answer carrying the news that waited under it, as rows (`carried`); news
 * (a batch, or one update, the rows that joined it later included, with when the newest it went out
 * with was written, whether any of it is now, and whether it points to a question on an issue, a
 * now note the plugin writes); or not the plugin's notes at all.
 */
export type Shown = { kind: "note" } | { kind: "answer"; carried: Batch } | { kind: "news"; batch: Batch; newestAt: number; now: boolean; pointer: boolean } | { kind: "other" };

/**
 * A message the user gets: the start of the turn that showed it, whether it answers them, whether it
 * carries something they must act on (now), what they read of it at a glance (characters), the batch
 * it carries, its own news or the news an answer carries under it, and whether it is a push. why the turn's start: an answer that lands after the hour
 * turns is still its turn's, so every measure counts the same active hours.
 */
export type Message = { at: number; prompted: boolean; now: boolean; pointer: boolean; glance: number; batch: Batch | null; push: boolean };

export type Activity = {
  kind: "one-thread" | "chat";
  /** Every turn the user would see go by, of the chat and its work thread: when, and who started it. */
  turns: readonly { at: number; by: By }[];
  /** How many turns of the manager's model each started. */
  started: Record<By, number>;
  messages: readonly Message[];
  /** Each wake, and whether the user got anything from it. */
  wakes: readonly { at: number; spoke: boolean }[];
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
  const messages = spoken.map(({ at, by, messages: said }) => ({ at, prompted: by === "user", now: false, pointer: false, glance: said.map(({ text }) => text).join("\n\n").length, batch: null, push: by !== "user" }));
  return {
    kind: "one-thread",
    turns,
    started: startedBy(turns),
    messages,
    wakes: turns.filter(({ by }) => by === "wake").map(({ at, messages: said }) => ({ at, spoke: said.length > 0 })),
    narratedTurns: turns.filter(({ messages: said }) => said.length > 1).length,
    calls: [],
  };
}

/**
 * A manager with a chat: the chat's messages, read at a glance by their first paragraph, and its
 * work thread's wakes and crew_reply calls. A message answers the user only in their own turn; any
 * other, news or a question the manager asks, is unprompted. A wake spoke when a crew_reply of its
 * was accepted or it asked a question. `shown` reads a message back as the plugin draws it.
 *
 * A push is estimated, not observed: bb pushes a message the user hasn't read by the time it lands,
 * and the log holds no reads. Every unprompted message counts, but news that waited and went out
 * as the user's turn closed (the newest update it went out with written well before it posted):
 * they were there. One sent while they had the chat open counts too, so this is the most it could
 * be. A row that joined an unread message is no message of the log, and pushes nothing.
 *
 * Only the work turns that started once the chat was made (`servedFrom`) count. why: a manager that
 * turned its chat on keeps its own thread's history as the work thread, and that was no chat's.
 */
export function chatActivity(chat: readonly Turn[], allWork: readonly Turn[], shown: (message: Said) => Shown, servedFrom: number): Activity {
  const work = allWork.filter(({ at }) => at >= servedFrom);
  const messages = chat.flatMap((turn) => turn.messages.map((said) => chatMessageOf(turn, said, shown(said))));
  return {
    kind: "chat",
    turns: [...chat, ...work],
    started: startedBy(work),
    messages,
    wakes: work.filter(({ by }) => by === "wake").map(({ at, replies, asked }) => ({ at, spoke: replies.some(isAccepted) || asked > 0 })),
    narratedTurns: chat.filter(({ messages: said }) => said.length > 1).length,
    calls: work.flatMap(({ seq, replies }) => replies.map((reply) => ({ turn: seq, reply }))),
  };
}

export const isAccepted = ({ outcome }: Reply): boolean => outcome !== "refused";

/**
 * How many of a batch's rows show as current an update a later one in their row replaced, `asks`
 * telling which updates point to a question. why not a row a question leads: the question leads its
 * issue's row by design (news/batch.ts rows), with the issue's news under it, later updates included.
 */
export const replacedIn = <U extends { at: number }>(rows: readonly { latest: U; earlier: readonly U[] }[], asks: (update: U) => boolean): number =>
  rows.filter(({ latest, earlier }) => !asks(latest) && earlier.some(({ at }) => at > latest.at)).length;

/**
 * A message's rows as they stood when only the updates `posted` keeps had gone out: each row's
 * updates that had, in the order the chatNotes read draws them, the first left its latest, and no
 * row left with none. why: rows join a message after it is posted, and a report cut at a moment
 * counts none that joined after it. why the drawn order, never re-sorted: replacedIn measures it,
 * and a sort would hide a row that draws a stale update as current.
 */
export function rowsAsOf<R extends { latest: { at: number }; earlier: readonly R["latest"][] }>(rows: readonly R[], posted: (update: R["latest"]) => boolean): R[] {
  return rows.flatMap((row) => {
    const [latest, ...earlier] = [row.latest, ...row.earlier].filter(posted);
    return latest === undefined ? [] : [{ ...row, latest, earlier }];
  });
}

// ------------------------------------------------------------------ layer 2

/** What a reader takes in of a chat message at a glance: its first paragraph as shown, the directive that draws its rows and details left out, as bb's push reads it. */
function firstParagraph(markdown: string): string {
  const [lead] = parsedMarkdown(markdown.replace(DIRECTIVE_LINE, "")).children;
  return lead === undefined ? "" : toString(lead);
}

const startedBy = (turns: readonly Turn[]): Record<By, number> => ({
  user: turns.filter(({ by }) => by === "user").length,
  wake: turns.filter(({ by }) => by === "wake").length,
  agent: turns.filter(({ by }) => by === "agent").length,
});

/** A leaf directive on a line of its own, as `::rm-notes{ids="…"}`. */
const DIRECTIVE_LINE = /^::[a-z][a-z-]*\{[^\n]*\}[ \t]*$/gmu;

/**
 * A chat message: prompted when the user's own turn showed it and it isn't news, an answer carrying
 * news included, as its first paragraph is the answer's; a push unless prompted or released by the user.
 */
function chatMessageOf(turn: Turn, { at, text }: Said, read: Shown): Message {
  const prompted = turn.by === "user" && read.kind !== "news";
  const released = read.kind === "news" && at - read.newestAt > SENT_AS_WRITTEN;
  return {
    at: turn.at,
    prompted,
    now: read.kind === "news" && read.now,
    pointer: read.kind === "news" && read.pointer,
    glance: firstParagraph(text).length,
    batch: read.kind === "news" ? read.batch : read.kind === "answer" ? read.carried : null,
    push: !prompted && !released,
  };
}

/** How soon after its newest update news that went out at once posts: the relay posts it in the call that wrote it. */
const SENT_AS_WRITTEN = 2_000;
