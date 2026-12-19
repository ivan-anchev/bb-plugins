import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { failWrites } from "../../store/test-store.ts";
import { coordinating, ISSUE, issueIn, isRefusal, settled, textOf } from "../../test-harness.ts";
import { asShown } from "../fake-desk.ts";

// News from a wake goes out at once only while the user has read the chat; otherwise it waits, and
// goes out as one message when they read it, or with the next now note. Driven as bb drives the
// plugin: the user reads the chat (bb's experimental_thread.read), a wake's turn calls crew_reply,
// and bb counts a desk's turn as asking for attention a moment after it lands.

const MINUTE = 60_000;

/** A started manager with its chat on, which the user read and then left. */
async function chatting() {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.readChat(chatThreadId);
  /** The chat's turns after its first, which only says it opened: each one's messages, and whether it ended. */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ messages, end }) => ({ messages: messages.map(({ text }) => asShown(text)), ended: end !== null }));
  /**
   * `minutes` pass, then a wake's turn writes `note` with crew_reply and ends; what crew_reply
   * answered. As a manager does, a call refused for want of a line over the unread news is made again
   * with one: "Line: " and its summary.
   */
  const wake = async (minutes: number, note: { summary: string; now?: boolean; about?: string; unreadSummary?: string }) => {
    kit.clock.now += minutes * MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    const first = textOf(await kit.call("crew_reply", note, workThreadId));
    const said = first.includes("unreadSummary") ? textOf(await kit.call("crew_reply", { ...note, unreadSummary: `Line: ${note.summary}` }, workThreadId)) : first;
    await kit.idle(workThreadId, null);
    await settled();
    return said;
  };
  /** `minutes` pass, then the user opens the chat and moves in it. */
  const read = async (minutes: number) => {
    kit.clock.now += minutes * MINUTE;
    await kit.readChat(chatThreadId);
  };
  /** What the directive draws for the chat's last message. */
  const opened = async () => (await kit.rpc.chatNotes({ ids: idsIn(turns().at(-1)?.messages.at(-1) ?? "") }))?.message;
  const waiting = () => kit.store.waitingNotes(coordinatorId).map(({ summary }) => summary);
  /** A note's id, by its summary as the store keeps it. */
  const idOf = (summary: string) => z.string().parse(storage.db.prepare("SELECT id FROM chat_notes WHERE summary = ?").pluck().get(summary));
  /** Files an issue on the manager's board; its id. */
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  return { kit, db: storage.db, coordinatorId, workThreadId, chatThreadId, turns, wake, read, opened, waiting, idOf, filed };
}

const idsIn = (message: string): NoteId[] => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(message)?.[1]);
const lead = (message: string | undefined): string | undefined => message?.split("\n\n")[0];

test("with the chat read, a wake's news goes out at once as a message of its own, with its time under it", async () => {
  const { kit, turns, wake, opened } = await chatting();

  assert.match(await wake(5, { summary: "BBP-12 merged." }), /^Sent to the user's chat\./);

  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [[["BBP-12 merged."], true]]);
  const shown = await opened();
  assert.equal(shown?.kind, "note");
  assert.deepEqual(shown?.kind === "note" ? shown.news : null, { at: kit.clock.now, about: null }, "news shows when it was written");
  assert.deepEqual(kit.desks.problems(), []);
});

test("with the user away, one news message stays unread and three updates on two subjects wait, opening no turn; reading the chat sends them as one message: the newest line, then a row per subject, the later update first with the earlier under it", async () => {
  const { kit, turns, wake, read, opened, waiting, filed } = await chatting();
  const [merged, ci, handoff] = [await filed("Merge"), await filed("CI"), await filed("Handoff")];
  const start = kit.clock.now;

  assert.match(await wake(10, { summary: `${merged} merged.`, about: merged }), /^Sent/);
  assert.match(await wake(10, { summary: `${ci}'s CI is running.`, about: ci }), /^Kept/);
  assert.match(await wake(10, { summary: `${handoff} handed off.`, about: handoff }), /^Kept/);
  assert.match(await wake(10, { summary: `${ci}'s CI is green.`, about: ci.toLowerCase(), unreadSummary: `${ci}'s CI is green again; ${handoff} handed off.` }), /^Kept/);

  assert.deepEqual(turns(), [{ messages: [turns()[0]?.messages[0] ?? ""], ended: true }], "one message, and no turn left open: the row never reads Working");
  assert.deepEqual(waiting(), [`${ci}'s CI is running.`, `${handoff} handed off.`, `${ci}'s CI is green.`]);

  await read(5);
  assert.equal(turns().length, 2, "one more message");
  assert.equal(lead(turns()[1]?.messages[0]), `${ci}'s CI is green again; ${handoff} handed off.`, "led by the newest note's line");
  const [green, running, handedOff] = idsIn(turns()[1]?.messages[0] ?? "");
  const issue = (id: string) => ({ kind: "issue", issueId: id });
  // why no opensAt: a wake's request is shown nobody, and these wakes said nothing, so no update has a turn to open.
  assert.deepEqual(await opened(), {
    kind: "batch",
    rows: [
      { about: issue(ci), latest: { id: green, summary: `${ci}'s CI is green.`, visual: null, details: null, at: start + 40 * MINUTE }, earlier: [{ id: running, summary: `${ci}'s CI is running.`, visual: null, details: null, at: start + 20 * MINUTE }] },
      { about: issue(handoff), latest: { id: handedOff, summary: `${handoff} handed off.`, visual: null, details: null, at: start + 30 * MINUTE }, earlier: [] },
    ],
  });
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a now note while news is unread and two notes wait goes out at once with both, as one message led by its line naming all three, its row first", async () => {
  const { kit, workThreadId, turns, wake, opened, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14's CI is green." });
  await wake(10, { summary: "BBP-15 handed off." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  const line = "BBP-9 needs your call after three failed checks; BBP-15 handed off and BBP-14's CI is green.";

  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-9 gave up after three failed checks; it needs your call.", now: true, unreadSummary: line }, workThreadId)), /^Sent/);
  await kit.idle(workThreadId, null);
  await settled();

  assert.equal(turns().length, 2);
  assert.equal(lead(turns()[1]?.messages[0]), line, "its line, naming all three, is the first paragraph, which bb pushes");
  const shown = await opened();
  assert.deepEqual(shown?.kind === "batch" ? shown.rows.map(({ latest }) => latest.summary) : [], ["BBP-9 gave up after three failed checks; it needs your call.", "BBP-15 handed off.", "BBP-14's CI is green."]);
  assert.deepEqual(waiting(), []);
});

test("crew_reply's result says whether its news was sent or kept, and lists what the user hasn't read of it, a line per subject with its time, sent or waiting", async () => {
  const { kit, wake, filed } = await chatting();
  const ci = await filed("CI");
  const at = (minutes: number) => `${new Date(kit.clock.now + minutes * MINUTE).toISOString().slice(0, 16)}Z`;
  const [first, second, third] = [at(10), at(20), at(30)];

  assert.equal(
    await wake(10, { summary: "BBP-12 merged." }),
    `Sent to the user's chat. Write nothing more here, and finish only your bookkeeping.\n\nThe user hasn't read these of yours yet, a line per subject with its latest update, oldest first; don't say them again:\n- ${first}, sent: BBP-12 merged.`,
  );
  assert.equal(
    await wake(10, { summary: `${ci}'s CI is green.`, about: ci, unreadSummary: `${ci}'s CI is green.` }),
    `Kept, not sent yet: the user hasn't read your last news, or is busy with a message or question in the chat, so this waits and goes out with the rest as one message once they read the chat. Nothing more is needed from you for it. Write nothing more here, and finish only your bookkeeping.\n\nThe user hasn't read these of yours yet, a line per subject with its latest update, oldest first; don't say them again:\n- ${first}, sent: BBP-12 merged.\n- ${ci}, ${second}, waiting: ${ci}'s CI is green.`,
  );
  assert.match(await wake(10, { summary: "BBP-9 needs your call.", now: true, unreadSummary: `BBP-9 needs your call; ${ci}'s CI is green.` }), new RegExp(`\\n- ${first}, sent: BBP-12 merged\\.\\n- ${ci}, ${second}, sent: ${ci}'s CI is green\\.\\n- ${third}, sent, now: BBP-9 needs your call\\.$`));
});

test("news while a news message is unread is refused without a line, listing each unread update with its subject, time and whether it was sent or waits; with one, it is kept, and the result lists what is unread", async () => {
  const { kit, workThreadId, wake, waiting, filed } = await chatting();
  const [merged, ci] = [await filed("Merge"), await filed("CI")];
  await wake(10, { summary: `${merged} merged.`, about: merged });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  const sentAt = `${new Date(kit.clock.now - 10 * MINUTE).toISOString().slice(0, 16)}Z`;

  const missing = await kit.call("crew_reply", { summary: `${ci}'s CI is green.`, about: ci }, workThreadId);

  assert.ok(isRefusal(missing));
  assert.match(textOf(missing), /^crew_reply is refused, and nothing was sent: it has no unreadSummary\. The user has news of yours unread/);
  assert.match(textOf(missing), /most urgent first\. It leads the message only when several updates go out together in a message of their own, with no question's pointer among them, and is then its push, the only words the user's phone shows\. A lone update leads with its own summary/);
  assert.match(textOf(missing), new RegExp(`\\n- ${merged}, ${sentAt}, sent: ${merged} merged\\.$`));
  assert.deepEqual(waiting(), []);

  const kept = textOf(await kit.call("crew_reply", { summary: `${ci}'s CI is green.`, about: ci, unreadSummary: `${ci}'s CI is green.` }, workThreadId));
  assert.match(kept, /^Kept/);
  assert.match(kept, new RegExp(`\\n- ${merged}, ${sentAt}, sent: ${merged} merged\\.\\n- ${ci}, [0-9T:-]+Z, waiting: ${ci}'s CI is green\\.$`));
});

test("a refusal lists every unread update, the ones a later update on the same issue replaced included, each with its time", async () => {
  const { kit, workThreadId, wake, filed } = await chatting();
  const ci = await filed("CI");
  const at = (minutes: number) => `${new Date(kit.clock.now + minutes * MINUTE).toISOString().slice(0, 16)}Z`;
  const [sentAt, runningAt, greenAt] = [at(10), at(20), at(30)];
  await wake(10, { summary: "The previous build is archived.", about: "release archive" });
  await wake(10, { summary: "CI is running.", about: ci, unreadSummary: "CI is running." });
  await wake(10, { summary: "CI is green.", about: ci, unreadSummary: "CI is green." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const refused = await kit.call("crew_reply", { summary: "The guide is ready." }, workThreadId);

  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), new RegExp(`\\n- release archive, ${sentAt}, sent: The previous build is archived\\.\\n- ${ci}, ${greenAt}, waiting: CI is green\\.\\n  - earlier, ${runningAt}: CI is running\\.$`));
});

test("about names an issue whatever its case, one row for both; one not on the board is refused, naming it", async () => {
  const { kit, workThreadId, wake, read, opened, waiting, filed } = await chatting();
  const ci = await filed("CI");
  await wake(10, { summary: "BBP-12 merged." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const unknown = await kit.call("crew_reply", { summary: "BBP-999 shipped.", about: "BBP-999", unreadSummary: "BBP-999 shipped." }, workThreadId);

  assert.ok(isRefusal(unknown));
  assert.equal(textOf(unknown), "crew_reply is refused, and nothing was sent:\nabout names BBP-999, which isn't on your board. Name one of your issues by its id, or give what it is about a short name.");
  assert.deepEqual(waiting(), []);
  await kit.call("crew_reply", { summary: "CI is running.", about: ci.toLowerCase(), unreadSummary: "CI is running." }, workThreadId);
  await kit.idle(workThreadId, null);
  await wake(10, { summary: "CI is green.", about: ci, unreadSummary: "CI is green again." });

  await read(5);
  const shown = await opened();
  assert.deepEqual(shown?.kind === "batch" ? shown.rows.map(({ about, latest, earlier }) => [about, latest.summary, earlier.map(({ summary }) => summary)]) : shown, [[{ kind: "issue", issueId: ci }, "CI is green.", ["CI is running."]]]);
});

test("one waiting update that goes out because the user read leads with its own summary, not its line", async () => {
  const { turns, wake, read } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  assert.match(await wake(10, { summary: "BBP-14's CI is green.", unreadSummary: "CI is green." }), /^Kept/);

  await read(5);

  assert.equal(lead(turns()[1]?.messages[0]), "BBP-14's CI is green.");
});

test("two pieces of news back to back while the chat is read post one message and keep the second, before bb counts the first as unread", async () => {
  const { kit, workThreadId, chatThreadId, turns, waiting } = await chatting();
  kit.clock.now += MINUTE;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-12 merged." }, workThreadId)), /^Sent/);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.equal(kit.isRead(chatThreadId), true, "bb hasn't counted the first message yet");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-14 merged.", unreadSummary: "BBP-14 merged." }, workThreadId)), /^Kept/);

  assert.equal(turns().length, 1);
  assert.deepEqual(waiting(), ["BBP-14 merged."]);
});

test("a reader in the chat gets each piece of news as it comes: bb counts it read as it lands, so the next is due at once", async () => {
  const { turns, wake, read, waiting } = await chatting();

  assert.match(await wake(1, { summary: "BBP-12 merged." }), /^Sent/);
  await read(0);
  assert.match(await wake(1, { summary: "BBP-14 merged." }), /^Sent/);

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-14 merged."]]);
  assert.deepEqual(waiting(), []);
});

test("news kept before a restart survives it, and goes out when the user next reads the chat", async () => {
  const { kit, turns, wake, read, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });

  kit.reload();
  await kit.tick();
  assert.deepEqual(waiting(), ["BBP-14 merged."], "still unread, so it still waits");

  await read(5);
  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-14 merged."]]);
  assert.deepEqual(waiting(), []);
});

test("a read bb announced while the plugin missed it sends the waiting news at the next tick", async () => {
  const { kit, chatThreadId, turns, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });

  kit.clock.now += MINUTE;
  kit.thread(chatThreadId).lastReadAt = kit.clock.now;
  await kit.tick();

  assert.equal(turns().length, 2);
  assert.deepEqual(waiting(), []);
});

test("a read and the tick delivering at once post the waiting news once", async () => {
  const { kit, chatThreadId, turns, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });
  await wake(10, { summary: "BBP-15 merged." });

  kit.clock.now += MINUTE;
  await Promise.all([kit.readChat(chatThreadId), kit.tick(), kit.readChat(chatThreadId)]);

  assert.equal(turns().length, 2, "one batch");
  assert.deepEqual(idsIn(turns()[1]?.messages[0] ?? "").length, 2);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a delivery whose store write fails shows nothing and leaves the notes waiting; the next shows them once", async () => {
  const { kit, db, chatThreadId, turns, wake, read, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });
  await wake(10, { summary: "BBP-15 merged." });
  const restore = failWrites(db, "UPDATE", "chat_notes");

  await read(5);
  assert.equal(turns().length, 1, "nothing reached bb");
  assert.deepEqual(waiting(), ["BBP-14 merged.", "BBP-15 merged."], "the stamp failed, so both still wait");

  restore();
  await kit.tick();
  assert.deepEqual(waiting(), []);
  assert.equal(turns().length, 2, "the batch shows once");
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), [], "under a key bb never drew: bb would draw a key again as a second message");
  assert.deepEqual(kit.desks.problems(), []);
});

test("turning the chat off first posts its waiting news in the chat as one message, led by the manager's line, then closes the chat", async () => {
  const { kit, coordinatorId, turns, wake, opened, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });
  await wake(10, { summary: "BBP-15 merged." });

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.deepEqual(waiting(), []);
  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [
    [["BBP-12 merged."], true],
    [["Line: BBP-15 merged."], true],
  ]);
  const shown = await opened();
  assert.deepEqual(shown?.kind === "batch" ? shown.rows.map(({ latest }) => latest.summary) : shown, ["BBP-15 merged.", "BBP-14 merged."]);
  assert.equal(kit.store.chatOf(coordinatorId), null, "and the chat is off");
  assert.deepEqual(kit.desks.problems(), []);
});

test("turning the chat off with nothing waiting posts nothing", async () => {
  const { kit, coordinatorId, turns, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.equal(turns().length, 1);
  assert.equal(kit.store.chatOf(coordinatorId), null);
});

test("turning the chat off whose waiting news fails to post is refused and changes nothing; once the store takes it, a second try posts it once and closes the chat", async () => {
  const { kit, db, coordinatorId, chatThreadId, turns, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });
  const restore = failWrites(db, "UPDATE", "chat_notes");

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), { code: "conflict", message: /^The news waiting in its chat couldn't be posted there, so the chat stays on\. Try again: / });

  assert.deepEqual(waiting(), ["BBP-14 merged."], "still waiting");
  assert.notEqual(kit.store.chatOf(coordinatorId), null, "and the chat still on");
  restore();
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: false }), { threadId: kit.store.coordinator(coordinatorId)?.workThreadId });
  assert.deepEqual(waiting(), []);
  assert.equal(kit.store.chatOf(coordinatorId), null);
  assert.equal(turns().length, 2, "the news shows once");
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), [], "under a key bb never drew: bb would draw a key again as a second message");
  assert.deepEqual(kit.desks.problems(), []);
});

test("turning the chat off whose close fails after its news posted is refused; a second try closes it and posts nothing again", async () => {
  const { kit, db, coordinatorId, turns, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });
  const restore = failWrites(db, "UPDATE", "coordinators");

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), /forced failure/);

  assert.deepEqual(waiting(), [], "the news went out");
  assert.notEqual(kit.store.chatOf(coordinatorId), null, "the chat stayed on");
  restore();
  await kit.rpc.setChat({ coordinatorId, on: false });
  assert.equal(kit.store.chatOf(coordinatorId), null);
  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-14 merged."]], "posted once");
});

test("a now note carrying waiting news is refused without a line, or with its summary again, listing what to cover; a shorter line that is the summary's opening words is taken", async () => {
  const { kit, workThreadId, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  assert.match(await wake(10, { summary: "BBP-14's CI is green.", unreadSummary: "BBP-14's CI is green." }), /^Kept/);
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  const urgent = { summary: "BBP-9 gave up; BBP-14's CI is green and it waits on your call.", now: true };

  const missing = await kit.call("crew_reply", urgent, workThreadId);
  const echo = await kit.call("crew_reply", { ...urgent, unreadSummary: "bbp-9 gave up: BBP-14's CI is green, and it waits on your call" }, workThreadId);

  for (const refused of [missing, echo]) {
    assert.ok(isRefusal(refused));
    assert.match(textOf(refused), /unreadSummary is your one line over the updates that go out together[^]*leaving out what was sent already\.[^]*\n- [0-9T:-]+Z, sent: BBP-12 merged\.\n- [0-9T:-]+Z, waiting: BBP-14's CI is green\.$/);
  }
  assert.match(textOf(missing), /^crew_reply is refused, and nothing was sent: it has no unreadSummary\./);
  assert.match(textOf(echo), /^crew_reply is refused, and nothing was sent: its unreadSummary is its summary again/);
  assert.deepEqual(waiting(), ["BBP-14's CI is green."]);
  assert.match(textOf(await kit.call("crew_reply", { ...urgent, unreadSummary: "BBP-9 gave up; BBP-14's CI is green" }, workThreadId)), /^Sent/, "the refusal's advice works, with a line the summary opens with");
  assert.deepEqual(waiting(), []);
});

test("a second crew_reply in a work turn that already replied is refused as such, before any line is asked for", async () => {
  const { kit, workThreadId, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14's CI is green." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-15 handed off.", unreadSummary: "BBP-15 handed off; BBP-14's CI is green." }, workThreadId)), /^Kept/);

  const second = await kit.call("crew_reply", { summary: "BBP-9 needs your call.", now: true }, workThreadId);

  assert.ok(isRefusal(second));
  assert.match(textOf(second), /you already replied this turn/);
});

test("a now note going out alone needs no line, though news is unread, and leads with its own summary", async () => {
  const { turns, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });

  const said = await wake(10, { summary: "BBP-9 needs your call.", now: true });

  assert.match(said, /^Sent/);
  assert.equal(lead(turns()[1]?.messages[0]), "BBP-9 needs your call.");
});

// Asking while news waits: the answer that ends the user's turn carries the waiting news under it,
// in its one message, so nothing follows it. A now note, a question's pointer, a turn that ends on
// the fallback, and one a card holds, leave the news to go out as the turn closes, as its own message.

/** Two updates kept while one sent is unread: on the release, then on CI. */
async function twoWaiting() {
  const chat = await chatting();
  await chat.wake(10, { summary: "BBP-12 merged." });
  await chat.wake(10, { summary: "0.57.0 is out.", about: "the release" });
  await chat.wake(10, { summary: "BBP-14's CI is green.", about: "CI" });
  assert.deepEqual(chat.waiting(), ["0.57.0 is out.", "BBP-14's CI is green."]);
  return chat;
}

/** The user sends `text`, and the work turn reading it calls crew_reply with `note`; what it answered. */
async function asked(chat: Awaited<ReturnType<typeof chatting>>, text: string, note: { summary: string; details?: string }) {
  chat.kit.clock.now += MINUTE;
  await chat.kit.desks.send(chat.chatThreadId, [{ type: "text", text, mentions: [] }]);
  await settled();
  return chat.kit.call("crew_reply", note, chat.workThreadId);
}

/** The chat's turns after its first, each who opened it, its messages whole, and whether it ended. */
const shownTurns = ({ kit, chatThreadId }: { kit: Awaited<ReturnType<typeof chatting>>["kit"]; chatThreadId: string }) =>
  kit.desks.turns(chatThreadId).slice(1).map(({ by, messages, end }) => ({ by, messages: messages.map(({ text }) => asShown(text)), ended: end !== null }));

test("asking while two updates wait, none now, brings one message in the user's turn: the answer's summary, its Details, then the news as a row per subject; no turn follows", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting, idOf, opened } = chat;

  const answer = textOf(await asked(chat, "Is BBP-15 next?", { summary: "Yes, once BBP-14 merges.", details: "## Order\n\nBBP-14, then BBP-15." }));
  await kit.idle(workThreadId, null);
  await settled();

  const ids = [idOf("Yes, once BBP-14 merges."), idOf("BBP-14's CI is green."), idOf("0.57.0 is out.")];
  assert.deepEqual(shownTurns(chat), [
    { by: "desk", messages: [`BBP-12 merged.\n\n::rm-notes{ids="${idOf("BBP-12 merged.")}"}`], ended: true },
    { by: "user", messages: [`Yes, once BBP-14 merges.\n\n::rm-notes{ids="${ids.join(",")}"}`], ended: true },
  ]);
  const read = await opened();
  assert.equal(read?.kind, "answer");
  assert.deepEqual(read?.kind === "answer" && [read.note, read.rows.map(({ about, latest }) => [about, latest.summary])], [
    { id: ids[0], visual: null, details: "## Order\n\nBBP-14, then BBP-15." },
    [
      [{ kind: "words", words: "CI" }, "BBP-14's CI is green."],
      [{ kind: "words", words: "the release" }, "0.57.0 is out."],
    ],
  ]);
  assert.deepEqual(waiting(), []);
  assert.match(answer, /^Posted in the user's chat\./);
  assert.deepEqual(kit.desks.problems(), []);
});

test("one waiting update rides under an answer with no details as a row, and the answer's line draws it", async () => {
  const chat = await chatting();
  const { kit, workThreadId, waiting, idOf, opened } = chat;
  await chat.wake(10, { summary: "BBP-12 merged." });
  await chat.wake(10, { summary: "BBP-14's CI is green.", about: "CI" });

  await asked(chat, "Is BBP-15 next?", { summary: "Yes." });
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(shownTurns(chat).at(-1), { by: "user", messages: [`Yes.\n\n::rm-notes{ids="${idOf("Yes.")},${idOf("BBP-14's CI is green.")}"}`], ended: true }, "no only=summary: the line draws the row");
  const read = await opened();
  assert.deepEqual(read?.kind === "answer" && read.rows.map(({ latest }) => latest.summary), ["BBP-14's CI is green."]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("with a second message of the user's queued, the first answer goes alone and the second, which ends their turn, carries the news", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, chatThreadId, waiting, idOf } = chat;
  for (const text of ["Is BBP-15 next?", "And BBP-16?"]) await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }]);
  await settled();
  assert.match(textOf(await kit.call("crew_reply", { summary: "Yes." }, workThreadId)), /^Posted/);
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "the turn waits on the second message, so the first answer carries nothing");

  await kit.idle(workThreadId, null);
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("the second message waits in the queue"));
  await settled();
  await kit.call("crew_reply", { summary: "After it." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(shownTurns(chat).at(-1), {
    by: "user",
    messages: ["Yes.", `After it.\n\n::rm-notes{ids="${[idOf("After it."), idOf("BBP-14's CI is green."), idOf("0.57.0 is out.")].join(",")}"}`],
    ended: true,
  });
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a now note waiting on the user's message keeps its own message, with the news, as their turn closes; the answer goes alone", async () => {
  const chat = await chatting();
  const { kit, workThreadId, chatThreadId, waiting } = chat;
  await chat.wake(10, { summary: "BBP-12 merged." });
  await chat.wake(10, { summary: "0.57.0 is out.", about: "the release" });
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-9 failed twice.", now: true, unreadSummary: "BBP-9 failed twice; 0.57.0 is out." }, workThreadId)), /^Kept/);
  await kit.idle(workThreadId, null);
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("the message waits behind the wake"));
  await settled();

  await kit.call("crew_reply", { summary: "All green but BBP-9." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages }) => [by, messages.map(lead)]),
    [
      ["user", ["All green but BBP-9."]],
      ["desk", ["BBP-9 failed twice; 0.57.0 is out."]],
    ],
  );
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a user's turn that ends on the fallback, with no crew_reply, releases the waiting news as that turn closes, as its own message", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, chatThreadId, waiting } = chat;

  kit.clock.now += MINUTE;
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await settled();
  await kit.idle(workThreadId, "Yes, once BBP-14 merges.");
  await settled();

  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages }) => [by, messages.map(lead)]),
    [
      ["user", ["Yes, once BBP-14 merges."]],
      ["desk", ["Line: BBP-14's CI is green."]],
    ],
  );
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer while a question's card holds the user's turn goes alone; the news goes once the card settles and the turn closes", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, chatThreadId, waiting } = chat;
  kit.clock.now += MINUTE;
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Set up a digest", mentions: [] }]);
  await settled();
  await kit.call("crew_ask_user", { question: "Digest at 09:00 or 17:00?", options: ["09:00", "17:00"] }, workThreadId);
  await settled();

  await kit.call("crew_reply", { summary: "I asked when." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "the card holds the turn, so the news waits");
  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();

  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages }) => [by, messages.map(lead)]),
    [
      ["user", ["I asked when."]],
      ["desk", ["Line: BBP-14's CI is green."]],
    ],
  );
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer whose emit throws, or whose news stamp fails, leaves the reply unrecorded and the news waiting; the manager's retry posts both in one message", async () => {
  const chat = await twoWaiting();
  const { kit, db, workThreadId, chatThreadId, coordinatorId, waiting, idOf } = chat;
  // why counted in the store: a reply recorded for the work turn would refuse the retry as already said.
  const replied = () => db.prepare("SELECT COUNT(*) FROM chat_replies").pluck().get();
  const before = replied();

  kit.clock.now += MINUTE;
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await settled();

  kit.desks.failNextEmit(chatThreadId, "bb is gone");
  await assert.rejects(kit.call("crew_reply", { summary: "Yes." }, workThreadId), /bb is gone/);
  const restore = failWrites(db, "UPDATE", "chat_notes");
  await assert.rejects(kit.call("crew_reply", { summary: "Yes." }, workThreadId), /forced failure/);
  restore();
  assert.deepEqual([waiting(), replied(), shownTurns(chat).at(-1)?.messages], [["0.57.0 is out.", "BBP-14's CI is green."], before, []], "nothing kept, nothing shown");

  assert.match(textOf(await kit.call("crew_reply", { summary: "Yes." }, workThreadId)), /^Posted in the user's chat\./);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(shownTurns(chat).at(-1), { by: "user", messages: [`Yes.\n\n::rm-notes{ids="${[idOf("Yes."), idOf("BBP-14's CI is green."), idOf("0.57.0 is out.")].join(",")}"}`], ended: true });
  assert.deepEqual(kit.store.waitingNotes(coordinatorId), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("an unreadSummary that won't show as one line is refused with its count, and nothing is kept", async () => {
  const { kit, workThreadId, waiting } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const refused = await kit.call("crew_reply", { summary: "BBP-12 merged.", unreadSummary: "a".repeat(181) }, workThreadId);

  assert.ok(isRefusal(refused));
  assert.equal(textOf(refused), "crew_reply is refused, and nothing was sent:\nunreadSummary shows 181 characters; the chat shows at most 180. Aim for about 100 characters: keep what needs them first and the gist of the rest, and move the rest into details.");
  assert.deepEqual(waiting(), []);
});

test("a now note kept while the user's message was on its way goes out at the next tick once bb refuses that message", async () => {
  const { kit, workThreadId, chatThreadId, turns, waiting } = await chatting();
  const refuse = await kit.desks.refused(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const kept = textOf(await kit.call("crew_reply", { summary: "BBP-9 needs your call.", now: true }, workThreadId));
  await kit.idle(workThreadId, null);
  await settled();
  assert.match(kept, /^Kept/, "the message on its way holds it for that message's turn");
  assert.deepEqual(waiting(), ["BBP-9 needs your call."]);

  refuse();
  await kit.tick();
  await settled();

  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [[["BBP-9 needs your call."], true]]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

/** A message of the user's past what bb reads back in one answer (8 MiB, bb 0.52). */
const OVERSIZED = [{ type: "text" as const, text: "a".repeat(8 * 1024 * 1024), mentions: [] }];

test("a message past what bb reads back (8 MiB) is never passed on: the chat says why at once, and news after it goes out", async () => {
  const { kit, chatThreadId, turns, wake, waiting } = await chatting();
  const sends = kit.sent().length;

  await kit.desks.send(chatThreadId, OVERSIZED);
  await settled();

  assert.deepEqual(kit.sent().slice(sends), [], "the work thread never holds it, so every read of its requests stays under bb's cap");
  assert.deepEqual(turns(), [{ messages: ["I couldn't pass that on to my work thread: your message is 8.0 MiB, and bb reads one back only under 8 MiB. Send it in parts, or attach it as a file."], ended: true }]);

  assert.match(await wake(10, { summary: "BBP-12 merged." }), /^Sent/);
  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]).at(-1), [["BBP-12 merged."], true]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("bb's notice after a message past what bb reads back is still taken, so a now note goes out at once", async () => {
  const { kit, chatThreadId, turns, wake } = await chatting();
  await kit.desks.send(chatThreadId, OVERSIZED);
  await settled();

  await kit.desks.notice(chatThreadId, "thr_x is now a child of this thread.");
  await settled();

  assert.match(await wake(10, { summary: "BBP-9 needs your call.", now: true }), /^Sent/);
  assert.equal(lead(turns().at(-1)?.messages[0]), "BBP-9 needs your call.");
  assert.deepEqual(kit.desks.problems(), []);
});
