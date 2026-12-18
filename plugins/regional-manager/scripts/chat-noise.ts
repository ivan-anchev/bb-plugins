// How noisy a regional manager is, measured the same way before and after its chat (the chat-noise
// design's yardstick): run on a manager's one thread for the baseline, on its chat for the result.
// A tool for people and agents, outside the plugin's build. It only reads, and writes no file: bb's
// logs and, for a chat, what the plugin's chatNotes RPC draws of each message.
//
//   node scripts/chat-noise.ts <thread id> [--since 2026-11-23] [--to-seq 38582] [--bb <bb command>] [--timeline]
//
// --since     count turns from this UTC day or moment on, as 2026-11-23 or 2026-12-18T17:20:49Z.
// --to-seq    read the thread's log up to this sequence (a chat's work thread up to that moment).
// --bb        the bb to ask, such as a wrapper pointed at a throwaway server (default: bb).
// --timeline  print a one-thread manager's timeline with no words (scripts/chat-noise/timeline.ts) as JSON, instead of the report.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { z } from "zod";
import { coordinatorContract, publishedContract, type ChatNotes } from "../src/contract.ts";
import { idsInMessage } from "../src/model/chat/note.ts";
import { chatActivity, oneThreadActivity, type Activity, type Shown } from "./chat-noise/activity.ts";
import { noiseOf } from "./chat-noise/noise.ts";
import { reportLines } from "./chat-noise/report.ts";
import { timelineOf } from "./chat-noise/timeline.ts";
import { eventSchema, turnsOf, type Event, type Role, type Said, type Turn } from "./chat-noise/turns.ts";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { since: { type: "string" }, "to-seq": { type: "string" }, bb: { type: "string", default: "bb" }, timeline: { type: "boolean", default: false } } });
const [threadId] = positionals;
if (threadId === undefined) throw new Error("usage: node scripts/chat-noise.ts <thread id> [--since 2026-11-23] [--to-seq 38582] [--bb <bb command>] [--timeline]");
const since = values.since === undefined ? 0 : Date.parse(values.since);
const toSeq = values["to-seq"] === undefined ? Number.POSITIVE_INFINITY : Number(values["to-seq"]);

const log = loggedUpTo(threadId, toSeq);
const thread = threadOf(threadId);
// why a chat's work thread up front: a chat started with a goal for later has none until that goal is sent.
const workThreadId = thread.providerId.startsWith("rm-chat-") ? workThreadOf(threadId) : undefined;
if (values.timeline) console.log(JSON.stringify(timelineOf(turnsFrom(log, "one-thread"))));
else console.log(reportLines(headingOf(log), noiseOf(workThreadId === undefined ? oneThreadActivity(turnsFrom(log, "one-thread")) : chatOf(log, workThreadId))).join("\n"));

// ------------------------------------------------------------------ layer 2

/**
 * A chat's activity: its own messages, read back through the plugin, and its work thread's wakes and
 * calls (none without one) while this chat served the manager: from its making until it was archived
 * (the Chat switch off), and no later than the chat's last event read.
 */
function chatOf(chatLog: readonly Event[], workThreadId: string | null): Activity {
  const until = toSeq === Number.POSITIVE_INFINITY ? (thread.archivedAt ?? Number.POSITIVE_INFINITY) : Math.max(...chatLog.map(({ createdAt }) => createdAt));
  const work = workThreadId === null ? [] : turnsFrom(loggedUpTo(workThreadId, Number.POSITIVE_INFINITY), "work");
  return chatActivity(turnsFrom(chatLog, "chat"), work, shownOf, { from: thread.createdAt, until });
}

/** The turns of a log from `since` on. */
function turnsFrom(events: readonly Event[], role: Role): Turn[] {
  return turnsOf(events, role).filter(({ at }) => at >= since);
}

function headingOf(events: readonly Event[]): string {
  const last = events.at(-1);
  const from = since === 0 ? "its first turn" : new Date(since).toISOString().slice(0, 16) + "Z";
  const work = workThreadId === null ? ", and no work thread yet: its first message hasn't reached one" : "";
  return `${threadId}, from ${from} to sequence ${last?.seq ?? 0} (${last === undefined ? "no events" : new Date(last.createdAt).toISOString().slice(0, 16) + "Z"})${work}`;
}

/** A chat message as the plugin draws it, from its chatNotes RPC: one note that isn't news, news with its rows, or none of its notes. */
function shownOf({ text }: Said): Shown {
  const ids = idsInMessage(text);
  const read = ids.length === 0 ? null : coordinatorContract.chatNotes.output.parse(rpc("chatNotes", { ids }));
  if (read === null) return { kind: "other" };
  const { message } = read;
  if (message.kind === "note") return message.news === null ? { kind: "note" } : { kind: "news", batch: { updates: 1, rows: 1, replacedShown: 0 }, newestAt: message.news.at };
  const updates = message.rows.flatMap(({ latest, earlier }) => [latest, ...earlier]);
  return { kind: "news", batch: { updates: updates.length, rows: message.rows.length, replacedShown: replacedShown(message.rows) }, newestAt: Math.max(...updates.map(({ at }) => at)) };
}

type Rows = Extract<ChatNotes["message"], { kind: "batch" }>["rows"];

/**
 * Rows that show as current an update a later one in their row replaced. why within a row: a
 * question's pointer is a row of its own beside its issue's news by design (batch.ts rows), so two
 * rows on one issue replace nothing.
 */
function replacedShown(rows: Rows): number {
  return rows.filter(({ latest, earlier }) => earlier.some(({ at }) => at > latest.at)).length;
}

/** The thread's log, up to a sequence. */
function loggedUpTo(id: string, seq: number): Event[] {
  return z
    .array(eventSchema)
    .parse(JSON.parse(bb(["thread", "log", id, "--all", "--json"])))
    .filter((event) => event.seq <= seq);
}

function threadOf(id: string): { providerId: string; createdAt: number; archivedAt: number | null } {
  return z.object({ thread: z.object({ providerId: z.string(), createdAt: z.number(), archivedAt: z.number().nullable() }) }).parse(JSON.parse(bb(["thread", "show", id, "--json"]))).thread;
}

/** A chat's work thread; null while its first message hasn't reached one. */
function workThreadOf(chatId: string): string | null {
  const { coordinators } = publishedContract.coordinators.output.parse(rpc("coordinators", {}));
  const manager = coordinators.find((coordinator) => coordinator.threadId === chatId);
  if (manager === undefined) throw new Error(`${chatId} is no regional manager's chat`);
  return manager.workThreadId;
}

/** A regional-manager RPC's answer, its input piped in, so the measure writes no file. */
function rpc(method: string, input: unknown): unknown {
  return JSON.parse(bb(["plugin", "rpc", "call", "regional-manager", method, "--input-file", "/dev/stdin", "--json"], JSON.stringify(input)));
}

function bb(args: string[], input = ""): string {
  return execFileSync(values.bb, args, { encoding: "utf8", input, maxBuffer: 2 ** 30, stdio: ["pipe", "pipe", "inherit"] });
}
