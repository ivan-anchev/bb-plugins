// How noisy a regional manager is, measured the same way before and after its chat (the chat-noise
// design's yardstick): run on a manager's one thread for the baseline, on its chat for the result.
// A tool for people and agents, outside the plugin's build. It only reads, and writes no file: bb's
// logs and, for a chat, what the plugin's chatNotes RPC draws of each message and, from the plugin's
// store opened read-only, each note's urgency and question link. Run it on the bb server's machine.
//
//   node scripts/chat-noise.ts <thread id> [--since 2026-11-23] [--to-seq 38582] [--bb <bb command>] [--timeline]
//
// --since     count turns from this UTC day or moment on, as 2026-11-23 or 2026-12-18T17:20:49Z.
// --to-seq    read the thread's log up to this sequence (a chat's work thread up to that moment).
// --bb        the bb to ask, such as a wrapper pointed at a throwaway server (default: bb).
// --timeline  print a one-thread manager's timeline with no words (scripts/chat-noise/timeline.ts) as JSON, instead of the report.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { z } from "zod";
import { coordinatorContract, publishedContract } from "../src/contract.ts";
import { idsInMessage } from "../src/model/chat/note.ts";
import { chatActivity, oneThreadActivity, replacedIn, rowsAsOf, type Activity, type Shown } from "./chat-noise/activity.ts";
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
const notesStore = workThreadId === undefined ? null : notesStoreOf();
if (values.timeline) console.log(JSON.stringify(timelineOf(turnsFrom(log, "one-thread"))));
else console.log(reportLines(headingOf(log), noiseOf(workThreadId === undefined ? oneThreadActivity(turnsFrom(log, "one-thread")) : chatOf(log, workThreadId))).join("\n"));

// ------------------------------------------------------------------ layer 2

/**
 * A chat's activity: its own messages, read back through the plugin, and its work thread's wakes and
 * calls (none without one) while this chat served the manager: from its making until it was archived
 * (the Chat switch off), and no later than the chat's last event read.
 */
function chatOf(chatLog: readonly Event[], workThreadId: string | null): Activity {
  // why the work log cut at a moment, before its turns are made: a call that ended after the chat's last event read is no part of what it showed.
  const until = toSeq === Number.POSITIVE_INFINITY ? (thread.archivedAt ?? Number.POSITIVE_INFINITY) : Math.max(...chatLog.map(({ createdAt }) => createdAt));
  const work = workThreadId === null ? [] : turnsFrom(loggedUpTo(workThreadId, Number.POSITIVE_INFINITY), "work", until);
  return chatActivity(turnsFrom(chatLog, "chat"), work, shownAsOf(until), thread.createdAt);
}

/** The turns of a log from `since` on, as it stood at `until`. */
function turnsFrom(events: readonly Event[], role: Role, until?: number): Turn[] {
  return turnsOf(events, role, until).filter(({ at }) => at >= since);
}

function headingOf(events: readonly Event[]): string {
  const last = events.at(-1);
  const from = since === 0 ? "its first turn" : new Date(since).toISOString().slice(0, 16) + "Z";
  const work = workThreadId === null ? ", and no work thread yet: its first message hasn't reached one" : "";
  return `${threadId}, from ${from} to sequence ${last?.seq ?? 0} (${last === undefined ? "no events" : new Date(last.createdAt).toISOString().slice(0, 16) + "Z"})${work}`;
}

/**
 * A chat message as the plugin draws it, from its chatNotes RPC, as it stood at `until`: one note
 * that isn't news, an answer with the news it carries, news with its rows, those that joined it by
 * `until` included, or none of its notes; and, from its kept notes, whether any is now or points to
 * a question. why the newest it went out with: a row that joined it later was written after it
 * posted, and says nothing of how long its first updates waited.
 */
function shownAsOf(until: number): (said: Said) => Shown {
  return ({ at, text }) => {
    const ids = idsInMessage(text);
    const read = ids.length === 0 ? null : coordinatorContract.chatNotes.output.parse(rpc("chatNotes", { ids }));
    if (read === null) return { kind: "other" };
    const { message } = read;
    const kept = keptNotes(message.kind === "note" ? [message.note.id] : [...ids, ...message.rows.flatMap(({ latest, earlier }) => [latest, ...earlier].map(({ id }) => id))]);
    const postedAt = (id: string): number => kept.get(id)?.postedAt ?? Number.POSITIVE_INFINITY;
    const kinds = { now: [...kept.values()].some(({ urgency }) => urgency === "now"), pointer: [...kept.values()].some(({ decisionId }) => decisionId !== null) };
    if (message.kind === "note") return message.news === null ? { kind: "note" } : { kind: "news", batch: { updates: 1, rows: 1, replacedShown: 0 }, newestAt: message.news.at, ...kinds };
    // why an answer's rows as written: they went out with it, never later.
    const rows = message.kind === "answer" ? message.rows : rowsAsOf(message.rows, ({ id }) => postedAt(id) <= until);
    const updates = rows.flatMap(({ latest, earlier }) => [latest, ...earlier]);
    const batch = { updates: updates.length, rows: rows.length, replacedShown: replacedIn(rows, ({ id }) => (kept.get(id)?.decisionId ?? null) !== null) };
    const postedWith = updates.filter(({ id }) => postedAt(id) <= at);
    return message.kind === "answer" ? { kind: "answer", carried: batch } : { kind: "news", batch, newestAt: Math.max(...postedWith.map((update) => update.at)), ...kinds };
  };
}

/**
 * The urgency, question link and posting time of the notes `ids`, by id, as the plugin keeps them
 * (its chat_notes table), read from its store in the bb data folder, opened read-only. why the store:
 * the chatNotes read hands the app none of them, and a pointer to a question is a now note the
 * plugin writes with no crew_reply.
 */
function keptNotes(ids: readonly string[]): ReadonlyMap<string, { urgency: string; decisionId: number | null; postedAt: number | null }> {
  if (notesStore === null) throw new Error("only a chat's messages are read back as notes");
  const rows = notesStore.prepare(`SELECT id, urgency, decision_id AS decisionId, posted_at AS postedAt FROM chat_notes WHERE id IN (${ids.map(() => "?").join(", ")})`).all(...ids);
  // why a number: the store keeps a question by its decisions row (inbox/decision-rows.ts).
  const kept = z.array(z.object({ id: z.string(), urgency: z.string(), decisionId: z.number().int().nullable(), postedAt: z.number().nullable() })).parse(rows);
  return new Map(kept.map(({ id, ...note }) => [id, note]));
}

/** The plugin's store in the data folder of the bb asked (bb status), opened read-only. */
function notesStoreOf(): DatabaseSync {
  const folder = /^Data dir: (.+)$/mu.exec(bb(["status"]))?.[1];
  if (folder === undefined) throw new Error("bb status named no data folder, which holds the plugin's notes");
  return new DatabaseSync(join(folder, "plugins", "regional-manager", "data.db"), { readOnly: true });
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
