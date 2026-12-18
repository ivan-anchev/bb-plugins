// A one-thread manager's timeline with no words in it: each turn's time, who started it, and how its
// message would go in a chat, for the replay test that feeds it through the chat's delivery rule and
// rows (src/model/chat/noise-replay.test.ts). Pure.
//
// Labels, as package A of the chat-noise design first measured the baseline: the user's turn that
// spoke is an answer; a wake's or an agent's is now when its first line names a block, a give-up or
// a cap, else news; a turn that said nothing is silent. A message's subject is the first issue named
// in its first line's first 90 characters, else none.
import type { By, Turn } from "./turns.ts";

export type Label = "answer" | "now" | "news" | "silent";
export type Moment = { at: number; by: By; label: Label; about: string | null };

export function timelineOf(turns: readonly Turn[]): Moment[] {
  return turns.map(({ at, by, messages }) => {
    const firstLine = messages.map(({ text }) => text).join("\n\n").trim().split("\n")[0] ?? "";
    return { at, by, label: labelOf(by, messages.length > 0, firstLine), about: firstLine.slice(0, SUBJECT_REACH).match(ISSUE)?.[0] ?? null };
  });
}

// ------------------------------------------------------------------ layer 2

const URGENT = /block|gave up|give up|gave-up|cap\b/iu;
const SUBJECT_REACH = 90;
const ISSUE = /\b(BBP-\d+|[A-Z]{2,5}-\d+)\b/u;

function labelOf(by: By, spoke: boolean, firstLine: string): Label {
  if (!spoke) return "silent";
  if (by === "user") return "answer";
  return URGENT.test(firstLine) ? "now" : "news";
}
