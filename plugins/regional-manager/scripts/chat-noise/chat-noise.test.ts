import assert from "node:assert/strict";
import { test } from "node:test";
import { chatActivity, oneThreadActivity, replacedIn, rowsAsOf, type Shown } from "./activity.ts";
import { noiseOf } from "./noise.ts";
import { reportLines } from "./report.ts";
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

test("a crew_reply ends posted, sent, joined, kept or refused, by its result's words, at its item's time; a refusal says why", () => {
  const [turn] = turnsOf(
    logOf(T0, [
      started,
      replied("completed", "Posted in the user's chat. Write nothing more here."),
      replied("completed", "Sent to the user's chat as a new message. Write nothing more here.", true),
      replied("completed", "Added to your unread message in the user's chat as a row: the user hasn't read that message yet."),
      replied("completed", "Kept, not sent yet: a message of the user's waits on your answer."),
      replied("failed", "crew_reply is refused, and nothing was sent:\nsummary shows 214 characters; the chat shows at most 180."),
      replied("failed", "crew_reply is refused, and nothing was sent:\nsummary runs 2,412 characters as written; it takes at most 2,000."),
      replied("failed", "crew_reply is refused: you already replied this turn."),
    ]),
    "work",
  );
  const at = (n: number) => T0 + n * 1_000;
  assert.deepEqual(turn?.replies, [
    { at: at(1), now: false, outcome: "posted" },
    { at: at(2), now: true, outcome: "sent" },
    { at: at(3), now: false, outcome: "joined" },
    { at: at(4), now: false, outcome: "kept" },
    { at: at(5), now: false, outcome: "refused", why: "length" },
    { at: at(6), now: false, outcome: "refused", why: "length" },
    { at: at(7), now: false, outcome: "refused", why: "other" },
  ]);
});

const SUMMARY = "[BBP-12](/plugins/regional-manager/x/BBP-12) merged; 0.57.0 is out.";
const SUMMARY_SHOWN = "BBP-12 merged; 0.57.0 is out.";
const DETAILS = "A long story. ".repeat(200);
const ALWAYS = 0;
const notes = (...n: number[]) => `::rm-notes{ids="${n.map((id) => `reply-00000000-0000-4000-8000-${String(id).padStart(12, "0")}`).join(",")}"}`;
const news = (newestAt: number, updates = 1, kinds = { now: false, pointer: false }): Shown => ({ kind: "news", batch: { updates, rows: updates, replacedShown: 0 }, newestAt, ...kinds });
const NOW = { now: true, pointer: false };
const POINTER = { now: true, pointer: true };

test("a chat message is read at a glance by its first paragraph as shown: not its rows, anything folded under it, or a link's address", () => {
  const chat = turnsOf(
    logOf(T0, [
      request("user", PLUGIN),
      started,
      said(`${SUMMARY}\n\n${notes(1)}\n\n<details><summary>More</summary>\n\n${DETAILS}\n\n</details>`),
      started,
      said(`BBP-9 needs your call; BBP-12 is out.\n\n${notes(2, 3)}`),
    ]),
    "chat",
  );
  const shown = (text: string): Shown => (text.includes("000000000002") ? news(T0, 2) : { kind: "note" });
  assert.deepEqual(
    chatActivity(chat, [], ({ text }) => shown(text), ALWAYS).messages.map(({ prompted, glance }) => ({ prompted, glance })),
    [
      { prompted: true, glance: SUMMARY_SHOWN.length },
      { prompted: false, glance: "BBP-9 needs your call; BBP-12 is out.".length },
    ],
  );
});

test("an answer carrying the news that waited counts as an answer, read at a glance by its own summary, and the report counts what rode under it, as rows of a batch", () => {
  const chat = turnsOf(logOf(T0, [request("user", PLUGIN), started, said(`Yes, once BBP-14 merges.\n\n${notes(1, 2, 3)}`)]), "chat");
  const carried = { updates: 2, rows: 2, replacedShown: 0 };
  const noise = noiseOf(chatActivity(chat, [], () => ({ kind: "answer", carried }), ALWAYS));
  assert.deepEqual(
    { unprompted: noise.unprompted.count, answers: noise.answers, pushes: noise.pushes.count, batches: [noise.batches.count, noise.batches.updates] },
    { unprompted: 0, answers: { count: 1, glance: { median: 24, p90: 24, max: 24 }, carrying: 1, carried: 2 }, pushes: 0, batches: [1, 2] },
  );
  const lines = reportLines("heading", noise);
  assert.ok(lines.includes("Updates that rode under answers: 2, in 1 of the 1 answers; each counts as part of its answer, not as an unprompted message."));
  assert.deepEqual(lines.filter((line) => line.includes("never waits")), [], "a pointer waits for a turn the user's message holds, so no line says it never waits");
});

test("the report holds every glance to the summary's 300 limit, with no median target, and counts as fitting a push only messages within its 180", () => {
  /** The noise of wakes that each posted one message whose first paragraph shows `length` characters. */
  const glancing = (...lengths: number[]) =>
    noiseOf(chatActivity(turnsOf(logOf(T0, lengths.flatMap((length, i) => [started, said(`${"a".repeat(length)}\n\n${notes(i + 1)}`)])), "chat"), [], () => ({ kind: "note" }), ALWAYS));
  const glanceLine = (lines: string[]) => lines.find((line) => line.startsWith("Glance, unprompted message")) ?? assert.fail("no glance line");

  const within = reportLines("heading", glancing(180, 181, 300));
  assert.match(glanceLine(within), /✓ every one ≤ 300$/u, "a median of 181 sets no target off");
  assert.ok(within.some((line) => line.startsWith("Unprompted messages: 3, 1 within 180 characters at a glance, what a push shows, 3 within 300.")), within.join("\n"));

  const over = reportLines("heading", glancing(180, 301));
  assert.match(glanceLine(over), /✗ every one ≤ 300$/u);
  assert.ok(over.some((line) => line.startsWith("Unprompted messages: 2, 1 within 180 characters at a glance, what a push shows, 1 within 300.")), over.join("\n"));
});

test("a question the manager asks on a wake is unprompted, though its context is a note of its own, and the wake that asked it spoke", () => {
  const chat = turnsOf(logOf(T0, [started, said(`Which retry policy should webhooks use?\n\n${notes(4)}`)]), "chat");
  const work = turnsOf(logOf(T0, [request("user", PLUGIN, "agent-only"), started, { type: "item/completed", data: { item: { type: "toolCall", id: "q", tool: "crew_ask_user", status: "completed", arguments: {}, result: "Asked." } } }]), "work");
  const activity = chatActivity(chat, work, () => ({ kind: "note" }), ALWAYS);
  assert.deepEqual(
    { messages: activity.messages.map(({ prompted, push }) => ({ prompted, push })), wakes: activity.wakes.map(({ spoke }) => spoke) },
    { messages: [{ prompted: false, push: true }], wakes: [true] },
  );
});

test("pushes are estimated at each posted message: news sent as written, a now message and a question's pointer are pushes; news that waited for the user's turn is not; unread news leaves now messages aside", () => {
  const chat = turnsOf(
    joined(
      logOf(T0, [request("user", PLUGIN), started, said(`Answer.\n\n${notes(5)}`)]),
      logOf(T0 + 60_000, [started, said(`Sent as written.\n\n${notes(6)}`)]),
      logOf(T0 + 120_000, [started, said(`Needs you now.\n\n${notes(7)}`)]),
      logOf(T0 + 180_000, [started, said(`Waited for the user's turn.\n\n${notes(8)}`)]),
      logOf(T0 + 240_000, [started, said("I have a question for you on BBP-4: cap images?")]),
    ),
    "chat",
  );
  const shown = ({ at, text }: { at: number; text: string }): Shown => {
    if (text.startsWith("Answer.")) return { kind: "note" };
    if (text.startsWith("Waited")) return news(T0 + 100_000);
    if (text.startsWith("Needs you")) return news(at, 1, NOW);
    return text.startsWith("I have") ? news(T0 + 239_000, 1, POINTER) : news(at);
  };
  const activity = chatActivity(chat, [], shown, ALWAYS);
  assert.deepEqual(
    activity.messages.map(({ prompted, now, pointer, push }) => ({ prompted, now, pointer, push })),
    [
      { prompted: true, now: false, pointer: false, push: false },
      { prompted: false, now: false, pointer: false, push: true },
      { prompted: false, now: true, pointer: false, push: true },
      { prompted: false, now: false, pointer: false, push: false },
      { prompted: false, now: true, pointer: true, push: true },
    ],
  );
  assert.equal(noiseOf(activity).unreadNews, 2, "every unread message but the now ones");
});

test("a message counts in the hour its turn started, so an answer landing after the hour turns adds no hour", () => {
  const chat = turnsOf(logOf(T0 + HOUR - 2_000, [request("user", PLUGIN), started, said(`Done.\n\n${notes(9)}`)]), "chat");
  const noise = noiseOf(chatActivity(chat, [], () => ({ kind: "note" }), ALWAYS));
  assert.deepEqual({ hours: noise.activeHours, glancePerHour: noise.glancePerHour }, { hours: 1, glancePerHour: { median: 5, p90: 5, max: 5 } });
});

test("only the work turns while the chat served the manager count: a one-thread manager's earlier history is no chat's", () => {
  const work = turnsOf(joined(logOf(T0, [request("user", null), started]), logOf(T0 + 9 * HOUR, [request("user", PLUGIN, "agent-only"), started])), "work");
  const noise = noiseOf(chatActivity([], work, () => ({ kind: "note" }), T0 + 9 * HOUR - 1_000));
  assert.deepEqual({ hours: noise.activeHours, wakes: noise.wakes.count }, { hours: 1, wakes: 1 });
});

test("a one-thread manager's turn is one message, read whole as written, and a push; a nested agent's words are not the manager's", () => {
  const turns = turnsOf(logOf(T0, [request("user", PLUGIN, "agent-only"), started, said(SUMMARY), nested("A subagent's report."), said(DETAILS)]), "one-thread");
  const [message] = oneThreadActivity(turns).messages;
  assert.deepEqual(message, { at: T0 + 1_000, prompted: false, now: false, pointer: false, glance: `${SUMMARY}\n\n${DETAILS}`.length, batch: null, push: true });
});

test("a chat's noise: news per active hour, quiet wakes, and refusals no accepted call followed", () => {
  const newsMessage = (n: number): Step => said(`Update ${n}.\n\n${notes(n)}`);
  const chat = turnsOf(joined(logOf(T0, [started, newsMessage(1)]), logOf(T0 + HOUR, [started, newsMessage(2), started, newsMessage(3)])), "chat");
  const work = turnsOf(
    joined(
      logOf(T0, [request("user", PLUGIN, "agent-only"), started, replied("failed", "crew_reply is refused: your chat hasn't opened yet."), replied("completed", "Sent to the user's chat as a new message.")]),
      logOf(T0 + HOUR, [request("user", PLUGIN, "agent-only"), started, replied("completed", "Kept, not sent yet", true), replied("failed", "summary shows 200 characters; the chat shows at most 180.")]),
      logOf(T0 + HOUR + 30_000, [request("user", PLUGIN, "agent-only"), started, replied("completed", "Added to your unread message in the user's chat as a row.")]),
      logOf(T0 + HOUR + 60_000, [request("user", PLUGIN, "agent-only"), started]),
    ),
    "work",
  );
  const noise = noiseOf(chatActivity(chat, work, ({ at }) => news(at), ALWAYS));
  assert.deepEqual(
    { hours: noise.activeHours, perHour: noise.unprompted.perHour, pushes: noise.pushes.count, wakes: noise.wakes, calls: noise.calls },
    {
      hours: 2,
      perHour: { median: 1.5, p90: 2, max: 2 },
      pushes: 3,
      wakes: { count: 4, spoke: 3 },
      calls: { count: 5, refusedLength: 1, refusedOther: 1, unrecovered: 1, nowKept: 1 },
    },
  );
});

test("a row shows an update as current only when a later one in that row replaced it; a question leading its issue's row, a later update under it, replaces nothing", () => {
  const asks = ({ id }: { id: string }) => id === "question";
  const questionLed = { about: { kind: "issue", issueId: "WEB-1" }, latest: { id: "question", at: T0 }, earlier: [{ id: "ready", at: T0 + 1_000 }] };
  assert.equal(replacedIn([questionLed], asks), 0);
  const stale = { about: null, latest: { id: "running", at: T0 }, earlier: [{ id: "green", at: T0 + 1_000 }] };
  assert.equal(replacedIn([stale], asks), 1);
  assert.equal(replacedIn([questionLed, stale], asks), 1, "only the ordinary row counts");
});

test("one unread news message and a question on an issue leave one unread news message: the question's pointer is now, a push, and never waits", () => {
  const chat = turnsOf(
    joined(
      logOf(T0, [request("user", PLUGIN), started, said(`Answer.\n\n${notes(20)}`)]),
      logOf(T0 + 60_000, [started, said(`WEB-1's design note is ready.\n\n${notes(21)}`)]),
      logOf(T0 + 120_000, [started, said(`I have a question for you on [WEB-1](/x/WEB-1): Retry with backoff or a fixed interval?\n\n${notes(22)}`)]),
    ),
    "chat",
  );
  const shown = ({ at, text }: { at: number; text: string }): Shown => (text.startsWith("Answer.") ? { kind: "note" } : news(at, 1, text.startsWith("I have") ? POINTER : { now: false, pointer: false }));
  const noise = noiseOf(chatActivity(chat, [], shown, ALWAYS));
  assert.deepEqual({ unreadNews: noise.unreadNews, now: noise.now, pushes: noise.pushes.count }, { unreadNews: 1, now: { count: 1, pointers: 1, pushes: 1 }, pushes: 2 });
});

test("a question's pointer that waited for the user's turn to close is a now message but no push, and the report counts only now messages' pushes on the now line", () => {
  // The user writes at T0 + 60 s; their turn starts a second later and is answered at T0 + 70 s.
  const userTurn = T0 + 60_000;
  const answeredAt = T0 + 70_000;
  const chat = turnsOf(
    joined(
      logOf(T0, [started, said(`BBP-9's agent is stuck.\n\n${notes(30)}`)]),
      logOf(userTurn, [request("user", PLUGIN), started]),
      logOf(answeredAt, [said(`Answer.\n\n${notes(31)}`), said(`I have a question for you on [BBP-4](/x/BBP-4): cap images?\n\n${notes(32)}`)]),
      logOf(T0 + 120_000, [started, said(`The release notes are drafted.\n\n${notes(33)}`)]),
    ),
    "chat",
  );
  // why asked at T0 + 65 s: mid-turn, between the turn's start and its answer, so the pointer waited for the turn to close.
  const askedAt = T0 + 65_000;
  const shown = ({ at, text }: { at: number; text: string }): Shown => {
    if (text.startsWith("Answer.")) return { kind: "note" };
    if (text.startsWith("I have")) return news(askedAt, 1, POINTER);
    return news(at, 1, text.startsWith("BBP-9") ? NOW : { now: false, pointer: false });
  };
  const noise = noiseOf(chatActivity(chat, [], shown, ALWAYS));
  assert.deepEqual({ now: noise.now, pushes: noise.pushes.count }, { now: { count: 2, pointers: 1, pushes: 1 }, pushes: 2 }, "the stuck agent and the release notes push; the pointer doesn't");
  const lines = reportLines("heading", noise);
  assert.ok(lines.includes("Now messages: 2, 1 of them pointing to a question on an issue; each is unprompted. Estimated pushes among now messages: 1."), lines.join("\n"));
  assert.ok(lines.some((line) => /\bPushes: 2\b/.test(line)), "the total counts the ordinary news push too");
});

test("a work log cut at a moment counts no crew_reply that completed after it", () => {
  const events = logOf(T0, [request("user", PLUGIN, "agent-only"), started, replied("completed", "Sent to the user's chat."), replied("failed", "summary shows 200 characters; the chat shows at most 180.")]);
  const cut = T0 + 2_000;
  assert.deepEqual(turnsOf(events, "work", cut)[0]?.replies.map(({ outcome }) => outcome), ["sent"]);
  assert.equal(noiseOf(chatActivity([], turnsOf(events, "work", cut), () => ({ kind: "note" }), ALWAYS)).calls.count, 1);
});

test("a message's rows as of a moment count only the updates posted by then: a later update that joined is left out, the one it replaced is the row's latest again, and a row of joined updates alone is dropped", () => {
  const update = (id: string, at: number) => ({ id, at });
  const rows = [
    { about: "CI", latest: update("green", T0 + 40_000), earlier: [update("running", T0)] },
    { about: "release", latest: update("out", T0 + 25_000), earlier: [] },
  ];
  const postedAt: Record<string, number> = { running: T0, green: T0 + 41_000, out: T0 + 26_000 };
  assert.deepEqual(rowsAsOf(rows, ({ id }) => (postedAt[id] ?? Infinity) <= T0 + 1_000), [{ about: "CI", latest: update("running", T0), earlier: [] }]);
  assert.deepEqual(rowsAsOf(rows, () => true), rows, "every update posted: as drawn now");
});

test("a row the read draws with a stale update as its latest still counts as showing it, every update posted or some cut off", () => {
  const update = (id: string, at: number) => ({ id, at });
  const stale = { about: "CI", latest: update("running", T0), earlier: [update("green", T0 + 40_000), update("queued", T0 - 10_000)] };
  const fine = { about: "release", latest: update("out", T0 + 25_000), earlier: [] };

  assert.equal(replacedIn(rowsAsOf([stale, fine], () => true), () => false), 1, "every update posted");
  assert.equal(replacedIn(rowsAsOf([stale, fine], ({ id }) => id !== "queued"), () => false), 1, "one cut off");
});
