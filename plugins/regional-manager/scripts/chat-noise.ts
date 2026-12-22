import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { z } from "zod";
import { coordinatorContract, publishedContract, type ChatNotes } from "../src/contract.ts";
import { idsInMessage } from "../src/model/chat/note.ts";
import { chatActivity, oneThreadActivity, type Activity, type Shown } from "./chat-noise/activity.ts";
import { noiseOf } from "./chat-noise/noise.ts";
import { reportLines } from "./chat-noise/report.ts";
import { eventSchema, turnsOf, type Event, type Role, type Said, type Turn } from "./chat-noise/turns.ts";

type ChatMessage = ChatNotes["message"];

const { positionals, values } = parseArgs({ allowPositionals: true, options: { since: { type: "string" }, "to-seq": { type: "string" }, bb: { type: "string", default: "bb" } } });
const [threadId] = positionals;
if (threadId === undefined) throw new Error("usage: node scripts/chat-noise.ts <thread id> [--since 2026-11-23] [--to-seq 38582] [--bb <bb command>]");
const since = values.since === undefined ? 0 : Date.parse(values.since);
const toSeq = values["to-seq"] === undefined ? Number.POSITIVE_INFINITY : Number(values["to-seq"]);

const log = loggedUpTo(threadId, toSeq);
const thread = threadOf(threadId);
const workThreadId = thread.providerId.startsWith("rm-chat-") ? workThreadOf(threadId) : undefined;
const notesStore = workThreadId === undefined ? null : notesStoreOf();
console.log(reportLines(headingOf(log), noiseOf(workThreadId === undefined ? oneThreadActivity(turnsFrom(log, "one-thread")) : chatOf(log, workThreadId))).join("\n"));

function chatOf(chatLog: readonly Event[], workThreadId: string | null): Activity {
  const until = toSeq === Number.POSITIVE_INFINITY ? (thread.archivedAt ?? Number.POSITIVE_INFINITY) : Math.max(...chatLog.map(({ createdAt }) => createdAt));
  const work = workThreadId === null ? [] : turnsFrom(loggedUpTo(workThreadId, Number.POSITIVE_INFINITY), "work", until);
  return chatActivity(turnsFrom(chatLog, "chat"), work, shownOf, thread.createdAt);
}

function turnsFrom(events: readonly Event[], role: Role, until?: number): Turn[] {
  return turnsOf(events, role, until).filter(({ at }) => at >= since);
}

function headingOf(events: readonly Event[]): string {
  const last = events.at(-1);
  const from = since === 0 ? "its first turn" : new Date(since).toISOString().slice(0, 16) + "Z";
  const work = workThreadId === null ? ", and no work thread yet: its first message hasn't reached one" : "";
  return `${threadId}, from ${from} to sequence ${last?.seq ?? 0} (${last === undefined ? "no events" : new Date(last.createdAt).toISOString().slice(0, 16) + "Z"})${work}`;
}

function shownOf({ at, text }: Said): Shown {
  const ids = idsInMessage(text);
  const read = ids.length === 0 ? null : coordinatorContract.chatNotes.output.parse(rpc("chatNotes", { ids }));
  if (read === null) return { kind: "other" };
  const updates = updatesOf(read.message);
  if (updates === null) return { kind: "note" };
  const kept = keptNotes([...ids, ...updates.map(({ id }) => id)]);
  const postedWith = updates.filter(({ id }) => (kept.get(id)?.postedAt ?? Number.POSITIVE_INFINITY) <= at);
  return {
    kind: "news",
    newestAt: Math.max(...(postedWith.length === 0 ? updates : postedWith).map((update) => update.at)),
    now: [...kept.values()].some(({ urgency }) => urgency === "now"),
    pointer: [...kept.values()].some(({ decisionId }) => decisionId !== null),
  };
}

function updatesOf(message: ChatMessage): { id: string; at: number }[] | null {
  switch (message.kind) {
    case "note":
      return message.news === null ? null : [{ id: message.note.id, at: message.news.at }];
    case "batch":
      return message.rows.flatMap(({ latest, earlier }) => [latest, ...earlier]);
    case "answer":
      return null;
    default:
      return message satisfies never;
  }
}

function keptNotes(ids: readonly string[]): ReadonlyMap<string, { urgency: string; decisionId: number | null; postedAt: number | null }> {
  if (notesStore === null) throw new Error("only a chat's messages are read back as notes");
  const rows = notesStore.prepare(`SELECT id, urgency, decision_id AS decisionId, posted_at AS postedAt FROM chat_notes WHERE id IN (${ids.map(() => "?").join(", ")})`).all(...ids);
  const kept = z.array(z.object({ id: z.string(), urgency: z.string(), decisionId: z.number().int().nullable(), postedAt: z.number().nullable() })).parse(rows);
  return new Map(kept.map(({ id, ...note }) => [id, note]));
}

function notesStoreOf(): DatabaseSync {
  const folder = /^Data dir: (.+)$/mu.exec(bb(["status"]))?.[1];
  if (folder === undefined) throw new Error("bb status named no data folder, which holds the plugin's notes");
  return new DatabaseSync(join(folder, "plugins", "regional-manager", "data.db"), { readOnly: true });
}

function loggedUpTo(id: string, seq: number): Event[] {
  return z
    .array(eventSchema)
    .parse(JSON.parse(bb(["thread", "log", id, "--all", "--json"])))
    .filter((event) => event.seq <= seq);
}

function threadOf(id: string): { providerId: string; createdAt: number; archivedAt: number | null } {
  return z.object({ thread: z.object({ providerId: z.string(), createdAt: z.number(), archivedAt: z.number().nullable() }) }).parse(JSON.parse(bb(["thread", "show", id, "--json"]))).thread;
}

function workThreadOf(chatId: string): string | null {
  const { coordinators } = publishedContract.coordinators.output.parse(rpc("coordinators", {}));
  const manager = coordinators.find((coordinator) => coordinator.threadId === chatId);
  if (manager === undefined) throw new Error(`${chatId} is no regional manager's chat`);
  return manager.workThreadId;
}

function rpc(method: string, input: unknown): unknown {
  return JSON.parse(bb(["plugin", "rpc", "call", "regional-manager", method, "--input-file", "/dev/stdin", "--json"], JSON.stringify(input)));
}

function bb(args: string[], input = ""): string {
  return execFileSync(values.bb, args, { encoding: "utf8", input, maxBuffer: 2 ** 30, stdio: ["pipe", "pipe", "inherit"] });
}
