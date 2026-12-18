import assert from "node:assert/strict";
import { test } from "node:test";
import { chatActivity, oneThreadActivity, type Shown } from "./activity.ts";
import { noiseOf } from "./noise.ts";
import { turnsOf, type Event, type Role } from "./turns.ts";

// The measure reads logs the way bb writes them: a turn's requests come before its turn/started, and
// its items after. A chat's messages are read at a glance by their first paragraph; a one-thread
// manager's whole. Who started a turn depends on what the thread is to its manager.

const HOUR = 3_600_000;
const T0 = 1_795_000_000_000 - (1_795_000_000_000 % HOUR);

/** A log written in order, each event a second after the last, from `start`. */
function logOf(start: number, steps: readonly Step[]): Event[] {
  return steps.map((step, n) => ({ seq: n + 1, createdAt: start + n * 1_000, ...step }));
}
type Step = Pick<Event, "type" | "data">;
/** Logs written one after another, as one log. */
const joined = (...logs: Event[][]): Event[] => logs.flat().map((event, n) => ({ ...event, seq: n + 1 }));

const request = (initiator: "user" | "agent", originPluginId: string | null, visibility?: "agent-only"): Step => ({
  type: "client/turn/requested",
  data: { initiator, originPluginId, input: [{ type: "text", text: "…", ...(visibility === undefined ? {} : { visibility }) }] },
});
const started: Step = { type: "turn/started", data: {} };
const said = (text: string): Step => ({ type: "item/completed", data: { item: { type: "agentMessage", id: "i", text } } });
const nested = (text: string): Step => ({ type: "item/completed", data: { parentToolCallId: "t1", item: { type: "agentMessage", id: "i", text } } });
const replied = (status: "completed" | "failed", result: string, now = false): Step => ({
  type: "item/completed",
  data: { item: { type: "toolCall", id: "c", tool: "crew_reply", status, arguments: now ? { summary: "…", now } : { summary: "…" }, result } },
});

const PLUGIN = "regional-manager";
const byOf = (role: Role, steps: Step[]) => turnsOf(logOf(T0, [...steps, started]), role)[0]?.by;

test("who starts a turn: a one-thread manager's wakes are the plugin's requests; a work thread's are anything but the user's message the chat passes on", () => {
  assert.deepEqual(
    [byOf("one-thread", [request("user", PLUGIN, "agent-only")]), byOf("one-thread", [request("user", PLUGIN)]), byOf("one-thread", [request("agent", null)]), byOf("one-thread", [request("user", null)])],
    ["wake", "wake", "agent", "user"],
  );
  assert.deepEqual(
    [byOf("work", [request("user", PLUGIN)]), byOf("work", [request("user", PLUGIN, "agent-only")]), byOf("work", [request("user", null)]), byOf("work", [request("agent", null)])],
    ["user", "wake", "wake", "agent"],
  );
  assert.deepEqual([byOf("chat", [request("user", PLUGIN)]), byOf("chat", [])], ["user", "wake"], "a chat turn no request started is the plugin's own post");
  assert.equal(byOf("one-thread", [request("agent", null), request("user", PLUGIN, "agent-only"), request("user", null)]), "user", "the user over a wake over an agent");
});

test("a crew_reply ends posted, sent, kept or refused, by its result's words; a refusal says why", () => {
  const [turn] = turnsOf(
    logOf(T0, [
      started,
      replied("completed", "Posted in the user's chat. Write nothing more here."),
      replied("completed", "Sent to the user's chat. Write nothing more here.", true),
      replied("completed", "Kept, not sent yet: the user hasn't read your last news."),
      replied("failed", "crew_reply is refused, and nothing was sent:\nsummary shows 214 characters; the chat shows at most 180."),
      replied("failed", "crew_reply is refused, and nothing was sent:\nsummary runs 2,412 characters as written; it takes at most 2,000."),
      replied("failed", "crew_reply is refused, and nothing was sent: it has no unreadSummary. The user has news of yours unread."),
      replied("failed", "crew_reply is refused, and nothing was sent: its unreadSummary is its summary again, so the push would name none."),
      replied("failed", "crew_reply is refused: you already replied this turn."),
    ]),
    "work",
  );
  assert.deepEqual(turn?.replies, [
    { now: false, outcome: "posted" },
    { now: true, outcome: "sent" },
    { now: false, outcome: "kept" },
    { now: false, outcome: "refused", why: "length" },
    { now: false, outcome: "refused", why: "length" },
    { now: false, outcome: "refused", why: "line" },
    { now: false, outcome: "refused", why: "line" },
    { now: false, outcome: "refused", why: "other" },
  ]);
});

const SUMMARY = "[BBP-12](/plugins/regional-manager/x/BBP-12) merged; 0.57.0 is out.";
const SUMMARY_SHOWN = "BBP-12 merged; 0.57.0 is out.";
const DETAILS = "A long story. ".repeat(200);

test("a chat message is read at a glance by its first paragraph as shown: not its rows, anything folded under it, or a link's address", () => {
  const chat = turnsOf(
    logOf(T0, [
      request("user", PLUGIN),
      started,
      said(`${SUMMARY}\n\n::rm-notes{ids="reply-00000000-0000-4000-8000-000000000001"}\n\n<details><summary>More</summary>\n\n${DETAILS}\n\n</details>`),
      started,
      said(`BBP-9 needs your call; BBP-12 is out.\n\n::rm-notes{ids="reply-00000000-0000-4000-8000-000000000002,reply-00000000-0000-4000-8000-000000000003"}`),
    ]),
    "chat",
  );
  const shown = (text: string): Shown => (text.includes("000000000002") ? { kind: "news", batch: { updates: 2, rows: 2, replacedShown: 0 } } : { kind: "answer" });
  const activity = chatActivity(chat, [], ({ text }) => shown(text));
  assert.deepEqual(
    activity.messages.map(({ prompted, glance }) => ({ prompted, glance })),
    [
      { prompted: true, glance: SUMMARY_SHOWN.length },
      { prompted: false, glance: "BBP-9 needs your call; BBP-12 is out.".length },
    ],
  );
});

test("a one-thread manager's turn is one message, read whole as written, and a nested agent's words are not the manager's", () => {
  const turns = turnsOf(logOf(T0, [request("user", PLUGIN, "agent-only"), started, said(SUMMARY), nested("A subagent's report."), said(DETAILS)]), "one-thread");
  const [message] = oneThreadActivity(turns).messages;
  assert.deepEqual(message, { at: T0 + 1_000, prompted: false, glance: `${SUMMARY}\n\n${DETAILS}`.length, batch: null });
});

test("a chat's noise: news per active hour, pushes only for news sent at once, quiet wakes, and refusals no accepted call followed", () => {
  const news = (n: number): Step => said(`Update ${n}.\n\n::rm-notes{ids="reply-00000000-0000-4000-8000-00000000000${n}"}`);
  const chat = turnsOf(joined(logOf(T0, [started, news(1)]), logOf(T0 + HOUR, [started, news(2), started, news(3)])), "chat");
  const work = turnsOf(
    joined(
      logOf(T0, [request("user", PLUGIN, "agent-only"), started, replied("failed", "it has no unreadSummary."), replied("completed", "Sent to the user's chat.")]),
      logOf(T0 + HOUR, [request("user", PLUGIN, "agent-only"), started, replied("completed", "Kept, not sent yet", true), replied("failed", "summary shows 200 characters; the chat shows at most 180.")]),
      logOf(T0 + HOUR + 60_000, [request("user", PLUGIN, "agent-only"), started]),
    ),
    "work",
  );
  const noise = noiseOf(chatActivity(chat, work, () => ({ kind: "news", batch: { updates: 1, rows: 1, replacedShown: 0 } })));
  assert.deepEqual(
    { hours: noise.activeHours, perHour: noise.unprompted.perHour, pushes: noise.pushes.count, wakes: noise.wakes, calls: noise.calls, unreadMax: noise.unreadMax },
    {
      hours: 2,
      perHour: { median: 1.5, p90: 2, max: 2 },
      pushes: 1,
      wakes: { count: 3, spoke: 2 },
      calls: { count: 4, refusedLength: 1, refusedLine: 1, refusedOther: 0, unrecovered: 1, nowKept: 1 },
      unreadMax: 3,
    },
  );
});
