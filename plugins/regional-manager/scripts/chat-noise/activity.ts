import { toString } from "mdast-util-to-string";
import { parsedMarkdown } from "../../src/model/markdown.ts";
import type { By, Reply, Said, Turn } from "./turns.ts";

export type Shown = { kind: "note" } | { kind: "news"; newestAt: number; now: boolean; pointer: boolean } | { kind: "other" };

export type Message = { at: number; prompted: boolean; now: boolean; pointer: boolean; glance: number; push: boolean };

export type Activity = {
  kind: "one-thread" | "chat";
  turns: readonly { at: number; by: By }[];
  started: Record<By, number>;
  messages: readonly Message[];
  wakes: readonly { at: number; spoke: boolean }[];
  narratedTurns: number;
  calls: readonly { turn: number; reply: Reply }[];
};

export function oneThreadActivity(turns: readonly Turn[]): Activity {
  const spoken = turns.filter(({ messages }) => messages.length > 0);
  const messages = spoken.map(({ at, by, messages: said }) => ({ at, prompted: by === "user", now: false, pointer: false, glance: said.map(({ text }) => text).join("\n\n").length, push: by !== "user" }));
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

function firstParagraph(markdown: string): string {
  const [lead] = parsedMarkdown(markdown.replace(DIRECTIVE_LINE, "")).children;
  return lead === undefined ? "" : toString(lead);
}

const startedBy = (turns: readonly Turn[]): Record<By, number> => ({
  user: turns.filter(({ by }) => by === "user").length,
  wake: turns.filter(({ by }) => by === "wake").length,
  agent: turns.filter(({ by }) => by === "agent").length,
});

const DIRECTIVE_LINE = /^::[a-z][a-z-]*\{[^\n]*\}[ \t]*$/gmu;

function chatMessageOf(turn: Turn, { at, text }: Said, read: Shown): Message {
  const prompted = turn.by === "user" && read.kind !== "news";
  const released = read.kind === "news" && at - read.newestAt > SENT_AS_WRITTEN;
  return {
    at: turn.at,
    prompted,
    now: read.kind === "news" && read.now,
    pointer: read.kind === "news" && read.pointer,
    glance: firstParagraph(text).length,
    push: !prompted && !released,
  };
}

const SENT_AS_WRITTEN = 2_000;
