import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { noteTag } from "../../../contract.ts";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { failWrites } from "../../store/test-store.ts";
import { coordinating, ISSUE, issueIn, settled, textOf } from "../../test-harness.ts";
import { asShown } from "../fake-desk.ts";

// News from a wake never waits for the user's read. While the chat's last message is news the user
// hasn't read since it was posted, an update joins it as a row: no new message, no push, and the
// app's read of it is refreshed so the open chat draws it. Otherwise it goes out at once as a message
// of its own. Driven as bb drives the plugin: the user reads the chat (bb's experimental_thread.read),
// a wake's turn calls crew_reply, and bb counts a desk's turn as asking for attention a moment after it lands.

const MINUTE = 60_000;

/** A started manager with its chat on, which the user read and then left. */
async function chatting() {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.readChat(chatThreadId);
  /** The chat's turns after its first, which only says it opened: each one's messages, and whether it ended. */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ messages, end }) => ({ messages: messages.map(({ text }) => asShown(text)), ended: end !== null }));
  /** `minutes` pass, then a wake's turn writes `note` with crew_reply and ends; what crew_reply answered. */
  const wake = async (minutes: number, note: { summary: string; now?: boolean; about?: string }) => {
    kit.clock.now += minutes * MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    const said = textOf(await kit.call("crew_reply", note, workThreadId));
    await kit.idle(workThreadId, null);
    await settled();
    return said;
  };
  /** `minutes` pass, then the user opens the chat and moves in it. */
  const read = async (minutes: number) => {
    kit.clock.now += minutes * MINUTE;
    await kit.readChat(chatThreadId);
  };
  /** What the directive draws for the chat's last message, read as the app reads it. */
  const opened = async () => (await kit.rpc.chatNotes({ ids: idsIn(turns().at(-1)?.messages.at(-1) ?? "") }))?.message;
  const waiting = () => kit.store.waitingNotes(coordinatorId).map(({ summary }) => summary);
  /** A note's id, by its summary as the store keeps it. */
  const idOf = (summary: string) => z.string().parse(storage.db.prepare("SELECT id FROM chat_notes WHERE summary = ?").pluck().get(summary));
  /** Files an issue on the manager's board; its id. */
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  /** When the chat last asked for the user's attention: bb pushes as it does, and a joined row never moves it. */
  const attention = () => kit.thread(chatThreadId).latestAttentionAt;
  return { kit, db: storage.db, coordinatorId, workThreadId, chatThreadId, turns, wake, read, opened, waiting, idOf, filed, attention };
}

const idsIn = (message: string): NoteId[] => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(message)?.[1]);
const lead = (message: string | undefined): string | undefined => message?.split("\n\n")[0];
/** A batch's rows as the directive draws them: each one's latest summary, and the summaries under Earlier. */
const rowsOf = (shown: Awaited<ReturnType<Awaited<ReturnType<typeof chatting>>["opened"]>>) =>
  shown?.kind === "batch" ? shown.rows.map(({ latest, earlier }) => [latest.summary, earlier.map(({ summary }) => summary)]) : shown;

const SENT = /^Sent to the user's chat as a new message\./;
const ADDED = /^Added to your unread message in the user's chat as a row/;

test("with the chat read, a wake's news goes out at once as a message of its own, with its time under it", async () => {
  const { kit, turns, wake, opened } = await chatting();

  assert.match(await wake(5, { summary: "BBP-12 merged." }), SENT);

  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [[["BBP-12 merged."], true]]);
  const shown = await opened();
  assert.equal(shown?.kind, "note");
  assert.deepEqual(shown?.kind === "note" ? shown.news : null, { at: kit.clock.now, about: null }, "news shows when it was written");
  assert.deepEqual(kit.desks.problems(), []);
});

test("with the user away, three updates on two subjects join the unread news message as rows, each refreshing the app's read of it: no new message, turn or push; its first paragraph stays the first update's, and the later update on a subject replaces its row with the earlier under Earlier", async () => {
  const { kit, turns, wake, opened, waiting, filed, idOf, attention } = await chatting();
  const [merged, ci, handoff] = [await filed("Merge"), await filed("CI"), await filed("Handoff")];
  const start = kit.clock.now;

  assert.match(await wake(10, { summary: `${merged} merged.`, about: merged }), SENT);
  const message = idOf(`${merged} merged.`);
  const [posted, pushedAt, refreshesBefore] = [turns(), attention(), kit.invalidated().length];
  assert.equal((await opened())?.kind, "note", "one update reads as a reply");

  assert.match(await wake(10, { summary: `${ci}'s CI is running.`, about: ci }), ADDED);
  assert.match(await wake(10, { summary: `${handoff} handed off.`, about: handoff }), ADDED);
  assert.match(await wake(10, { summary: `${ci}'s CI is green.`, about: ci.toLowerCase() }), ADDED);

  assert.deepEqual(turns(), posted, "no new message, and no turn left open: the row never reads Working");
  assert.equal(attention(), pushedAt, "nothing new asks for the user's attention, so nothing pushes");
  assert.deepEqual(kit.invalidated().slice(refreshesBefore), [noteTag(message), noteTag(message), noteTag(message)], "each row refreshes the message's read, so the open chat draws it");
  assert.equal(lead(turns()[0]?.messages[0]), `${merged} merged.`, "the first paragraph, its push, stays the first update's");
  const issue = (id: string) => ({ kind: "issue", issueId: id });
  // why no opensAt: a wake's request is shown nobody, and these wakes said nothing, so no update has a turn to open.
  assert.deepEqual(await opened(), {
    kind: "batch",
    rows: [
      { about: issue(ci), latest: { id: idOf(`${ci}'s CI is green.`), summary: `${ci}'s CI is green.`, visual: null, details: null, at: start + 40 * MINUTE }, earlier: [{ id: idOf(`${ci}'s CI is running.`), summary: `${ci}'s CI is running.`, visual: null, details: null, at: start + 20 * MINUTE }] },
      { about: issue(handoff), latest: { id: idOf(`${handoff} handed off.`), summary: `${handoff} handed off.`, visual: null, details: null, at: start + 30 * MINUTE }, earlier: [] },
      { about: issue(merged), latest: { id: message, summary: `${merged} merged.`, visual: null, details: null, at: start + 10 * MINUTE }, earlier: [] },
    ],
  });
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("moving in a chat with unread news posts nothing; the next update after that read posts a new message, which later news joins", async () => {
  const { kit, turns, wake, read, opened } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14's CI is green." });

  await read(5);
  assert.equal(turns().length, 1, "the read posts nothing");

  assert.match(await wake(10, { summary: "BBP-15 handed off." }), SENT);
  assert.match(await wake(10, { summary: "BBP-16 merged." }), ADDED);

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-15 handed off."]]);
  assert.deepEqual(rowsOf(await opened()), [
    ["BBP-16 merged.", []],
    ["BBP-15 handed off.", []],
  ]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a now note starts a message of its own, with a push, though news is unread; plain news after it joins it as a row, with no push, its first line still the now note's; the next now note starts its own", async () => {
  const { turns, wake, opened, attention } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  const before = attention();

  assert.match(await wake(10, { summary: "BBP-9 needs your call.", now: true }), SENT);
  const pushed = attention();
  assert.ok(pushed > before, "its turn asks for the user's attention, so bb pushes it");
  assert.equal((await opened())?.kind, "note", "the now note alone");
  assert.match(await wake(10, { summary: "BBP-14's CI is green.", about: "CI" }), ADDED);
  assert.equal(attention(), pushed, "a joined row asks for nothing");
  assert.deepEqual(rowsOf(await opened()), [
    ["BBP-9 needs your call.", []],
    ["BBP-14's CI is green.", []],
  ], "the now note's row first, then the joined one");
  assert.match(await wake(10, { summary: "BBP-4 failed twice.", now: true }), SENT);

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-9 needs your call."], ["BBP-4 failed twice."]]);
});

test("news after a message that isn't news, such as an answer, posts a new message though the user hasn't read the chat", async () => {
  const { kit, workThreadId, chatThreadId, turns, wake } = await chatting();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await settled();
  await kit.call("crew_reply", { summary: "Yes." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.match(await wake(10, { summary: "BBP-12 merged." }), SENT);

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["Yes."], ["BBP-12 merged."]]);
});

test("crew_reply's result says whether its news was sent as a message or added as a row, and lists what the user hasn't read of it, a line per subject with its time, earlier updates under it", async () => {
  const { kit, wake, filed } = await chatting();
  const ci = await filed("CI");
  const at = (minutes: number) => `${new Date(kit.clock.now + minutes * MINUTE).toISOString().slice(0, 16)}Z`;
  const [first, second, third] = [at(10), at(20), at(30)];
  const UNREAD = "\n\nThe user hasn't read these of yours yet, a line per subject with its latest update, or the question you asked on it, oldest first; don't say them again:";

  assert.equal(await wake(10, { summary: "BBP-12 merged." }), `Sent to the user's chat as a new message. Write nothing more here, and finish only your bookkeeping.${UNREAD}\n- ${first}, sent: BBP-12 merged.`);
  assert.equal(
    await wake(10, { summary: `${ci}'s CI is running.`, about: ci }),
    `Added to your unread message in the user's chat as a row: the user hasn't read that message yet, so this shows under it at once, with no new message or push. Write nothing more here, and finish only your bookkeeping.${UNREAD}\n- ${first}, sent: BBP-12 merged.\n- ${ci}, ${second}, sent: ${ci}'s CI is running.`,
  );
  assert.match(await wake(10, { summary: `${ci}'s CI is green.`, about: ci }), new RegExp(`\\n- ${first}, sent: BBP-12 merged\\.\\n- ${ci}, ${third}, sent: ${ci}'s CI is green\\.\\n  - earlier, ${second}: ${ci}'s CI is running\\.$`));
});

test("about names an issue whatever its case, one row for both; one not on the board is refused, naming it", async () => {
  const { kit, workThreadId, wake, opened, waiting, filed } = await chatting();
  const ci = await filed("CI");
  await wake(10, { summary: "BBP-12 merged." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const unknown = await kit.call("crew_reply", { summary: "BBP-999 shipped.", about: "BBP-999" }, workThreadId);

  assert.equal(textOf(unknown), "crew_reply is refused, and nothing was sent:\nabout names BBP-999, which isn't on your board. Name one of your issues by its id, or give what it is about a short name.");
  assert.deepEqual(waiting(), []);
  await kit.call("crew_reply", { summary: "CI is running.", about: ci.toLowerCase() }, workThreadId);
  await kit.idle(workThreadId, null);
  await wake(10, { summary: "CI is green.", about: ci });

  const shown = await opened();
  assert.deepEqual(shown?.kind === "batch" ? shown.rows.map(({ about, latest, earlier }) => [about, latest.summary, earlier.map(({ summary }) => summary)]) : shown, [
    [{ kind: "issue", issueId: ci }, "CI is green.", ["CI is running."]],
    [null, "BBP-12 merged.", []],
  ]);
});

test("two pieces of news back to back post one message; the second joins it before bb counts the first as unread", async () => {
  const { kit, workThreadId, chatThreadId, turns, waiting } = await chatting();
  kit.clock.now += MINUTE;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-12 merged." }, workThreadId)), SENT);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.equal(kit.isRead(chatThreadId), true, "bb hasn't counted the first message yet");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-14 merged." }, workThreadId)), ADDED);

  assert.equal(turns().length, 1);
  assert.deepEqual(waiting(), []);
});

test("a reader in the chat gets each piece of news as a message of its own: bb counts it read as it lands, so the next is no row of it", async () => {
  const { turns, wake, read, waiting } = await chatting();

  assert.match(await wake(1, { summary: "BBP-12 merged." }), SENT);
  await read(0);
  assert.match(await wake(1, { summary: "BBP-14 merged." }), SENT);

  assert.deepEqual(turns().map(({ messages }) => messages.map(lead)), [["BBP-12 merged."], ["BBP-14 merged."]]);
  assert.deepEqual(waiting(), []);
});

test("rows joined before a restart read back with their message after it, and the next update still joins it", async () => {
  const { kit, turns, wake, opened } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });

  kit.reload();
  await kit.tick();
  assert.equal(turns().length, 1, "the tick posts nothing");

  assert.match(await wake(10, { summary: "BBP-15 merged." }), ADDED);
  assert.deepEqual(rowsOf(await opened()), [
    ["BBP-15 merged.", []],
    ["BBP-14 merged.", []],
    ["BBP-12 merged.", []],
  ]);
});

test("a join whose store write fails adds no row and leaves the note waiting; the tick joins it once", async () => {
  const { kit, db, workThreadId, turns, wake, opened, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  const restore = failWrites(db, "UPDATE", "chat_notes");

  await assert.rejects(kit.call("crew_reply", { summary: "BBP-14 merged." }, workThreadId), /forced failure/);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual([waiting(), (await opened())?.kind], [["BBP-14 merged."], "note"], "kept, and no row: the message still reads as one note");

  restore();
  await kit.tick();
  assert.deepEqual(waiting(), []);
  assert.equal(turns().length, 1, "no message for it");
  assert.deepEqual(rowsOf(await opened()), [
    ["BBP-14 merged.", []],
    ["BBP-12 merged.", []],
  ]);
  assert.deepEqual(kit.desks.problems(), []);
});

// News waits only while a turn holds it: the user's message being read, or a question's card.

/** The user sends a message, queued behind a wake's turn, and each of `notes` is a crew_reply of a wake while it waits; each is kept. */
async function keptWhileAsked(chat: Awaited<ReturnType<typeof chatting>>, notes: readonly { summary: string; now?: boolean; about?: string }[], text = "Is BBP-15 next?") {
  const { kit, workThreadId, chatThreadId } = chat;
  kit.clock.now += MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }]);
  await settled();
  for (const [n, note] of notes.entries()) {
    if (n > 0) await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    assert.match(textOf(await kit.call("crew_reply", note, workThreadId)), /^Kept, not sent yet: a message of the user's waits on your answer, so this goes out under that answer, or as its turn closes\./);
    await kit.idle(workThreadId, null);
    await settled();
  }
}

/** Two updates kept while the user's message waits on the manager: on the release, then on CI. The message is still queued. */
async function twoWaiting() {
  const chat = await chatting();
  await chat.wake(10, { summary: "BBP-12 merged." });
  await keptWhileAsked(chat, [
    { summary: "0.57.0 is out.", about: "the release" },
    { summary: "BBP-14's CI is green.", about: "CI" },
  ]);
  assert.deepEqual(chat.waiting(), ["0.57.0 is out.", "BBP-14's CI is green."]);
  return chat;
}

/** bb sends the user's queued message to the work thread. */
async function dispatched({ kit, workThreadId }: Awaited<ReturnType<typeof chatting>>) {
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("the user's message waits in the queue"));
  await settled();
}

/** The chat's turns after its first, each who opened it, its messages whole, and whether it ended. */
const shownTurns = ({ kit, chatThreadId }: { kit: Awaited<ReturnType<typeof chatting>>["kit"]; chatThreadId: string }) =>
  kit.desks.turns(chatThreadId).slice(1).map(({ by, messages, end }) => ({ by, messages: messages.map(({ text }) => asShown(text)), ended: end !== null }));

/** How many messages the chat shows after its first: the news waiting goes into the turn the user's message holds open. */
const messagesOf = (chat: Parameters<typeof shownTurns>[0]): number => shownTurns(chat).flatMap(({ messages }) => messages).length;

test("turning the chat off first posts its waiting news in the chat as one message, led by its first update, then closes the chat", async () => {
  const chat = await twoWaiting();
  const { kit, coordinatorId, opened, waiting } = chat;

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.deepEqual(waiting(), []);
  assert.deepEqual(shownTurns(chat).map(({ messages }) => messages.map(lead)).at(-1), ["0.57.0 is out."]);
  assert.deepEqual(rowsOf(await opened()), [
    ["BBP-14's CI is green.", []],
    ["0.57.0 is out.", []],
  ]);
  assert.equal(kit.store.chatOf(coordinatorId), null, "and the chat is off");
});

test("turning the chat off with nothing waiting posts nothing", async () => {
  const { kit, coordinatorId, turns, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.equal(turns().length, 1);
  assert.equal(kit.store.chatOf(coordinatorId), null);
});

test("turning the chat off whose waiting news fails to post is refused and changes nothing; once the store takes it, a second try posts it once and closes the chat", async () => {
  const chat = await twoWaiting();
  const { kit, db, coordinatorId, chatThreadId, waiting } = chat;
  const before = messagesOf(chat);
  const restore = failWrites(db, "UPDATE", "chat_notes");

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), { code: "conflict", message: /^The news waiting in its chat couldn't be posted there, so the chat stays on\. Try again: / });

  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "still waiting");
  assert.notEqual(kit.store.chatOf(coordinatorId), null, "and the chat still on");
  restore();
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: false }), { threadId: kit.store.coordinator(coordinatorId)?.workThreadId });
  assert.deepEqual(waiting(), []);
  assert.equal(kit.store.chatOf(coordinatorId), null);
  assert.equal(messagesOf(chat), before + 1, "the news shows once");
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), [], "under a key bb never drew: bb would draw a key again as a second message");
});

test("turning the chat off whose close fails after its news posted is refused; a second try closes it and posts nothing again", async () => {
  const chat = await twoWaiting();
  const { kit, db, coordinatorId, waiting } = chat;
  const before = messagesOf(chat);
  const restore = failWrites(db, "UPDATE", "coordinators");

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: false }), /forced failure/);

  assert.deepEqual(waiting(), [], "the news went out");
  assert.notEqual(kit.store.chatOf(coordinatorId), null, "the chat stayed on");
  restore();
  await kit.rpc.setChat({ coordinatorId, on: false });
  assert.equal(kit.store.chatOf(coordinatorId), null);
  assert.equal(messagesOf(chat), before + 1, "posted once");
});

test("a second crew_reply in a work turn that already replied is refused as such", async () => {
  const { kit, workThreadId, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-15 handed off." }, workThreadId)), ADDED);

  const second = await kit.call("crew_reply", { summary: "BBP-9 needs your call.", now: true }, workThreadId);

  assert.match(textOf(second), /^crew_reply is refused: you already replied this turn/);
});

test("asking while two updates wait, none now, brings one message in the user's turn: the answer's summary, its Details, then the news as a row per subject; no turn follows", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting, idOf, opened } = chat;
  await dispatched(chat);

  const answer = textOf(await kit.call("crew_reply", { summary: "Yes, once BBP-14 merges.", details: "## Order\n\nBBP-14, then BBP-15." }, workThreadId));
  await kit.idle(workThreadId, null);
  await settled();

  const ids = [idOf("Yes, once BBP-14 merges."), idOf("BBP-14's CI is green."), idOf("0.57.0 is out.")];
  assert.deepEqual(shownTurns(chat), [
    { by: "desk", messages: [`BBP-12 merged.\n\n::rm-notes{ids="${idOf("BBP-12 merged.")}"}`], ended: true },
    { by: "user", messages: [`Yes, once BBP-14 merges.\n\n::rm-notes{ids="${ids.join(",")}"}`], ended: true },
  ]);
  const read = await opened();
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

test("news after an answer that carried news is no row of it: the answer is no news message, so it posts its own", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId } = chat;
  await dispatched(chat);
  await kit.call("crew_reply", { summary: "Yes." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.match(await chat.wake(10, { summary: "BBP-16 merged." }), SENT);
  assert.deepEqual(shownTurns(chat).map(({ messages }) => messages.map(lead)).slice(-2), [["Yes."], ["BBP-16 merged."]]);
});

test("one waiting update rides under an answer with no details as a row, and the answer's line draws it", async () => {
  const chat = await chatting();
  const { kit, workThreadId, waiting, idOf, opened } = chat;
  await keptWhileAsked(chat, [{ summary: "BBP-14's CI is green.", about: "CI" }]);
  await dispatched(chat);

  await kit.call("crew_reply", { summary: "Yes." }, workThreadId);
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
  await dispatched(chat);
  await kit.desks.send(chatThreadId, [{ type: "text", text: "And BBP-16?", mentions: [] }]);
  await settled();
  assert.match(textOf(await kit.call("crew_reply", { summary: "Yes." }, workThreadId)), /^Posted/);
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "the turn waits on the second message, so the first answer carries nothing");

  await kit.idle(workThreadId, null);
  await dispatched(chat);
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

test("a now note waiting on the user's message keeps a message of its own as their turn closes; the answer carries the plain news", async () => {
  const chat = await chatting();
  const { kit, workThreadId, waiting } = chat;
  await chat.wake(10, { summary: "BBP-12 merged." });
  await keptWhileAsked(chat, [
    { summary: "0.57.0 is out.", about: "the release" },
    { summary: "BBP-9 failed twice.", now: true },
  ]);
  await dispatched(chat);

  await kit.call("crew_reply", { summary: "All green but BBP-9." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages }) => [by, messages]),
    [
      ["user", [`All green but BBP-9.\n\n::rm-notes{ids="${chat.idOf("All green but BBP-9.")},${chat.idOf("0.57.0 is out.")}"}`]],
      ["desk", [`BBP-9 failed twice.\n\n::rm-notes{ids="${chat.idOf("BBP-9 failed twice.")}"}`]],
    ],
    "the plain news under the answer, the now note alone after it",
  );
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a user's turn that ends on the fallback, with no crew_reply, releases the waiting news as that turn closes, as its own message, led by its first update", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting } = chat;
  await dispatched(chat);

  await kit.idle(workThreadId, "Yes, once BBP-14 merges.");
  await settled();

  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages }) => [by, messages.map(lead)]),
    [
      ["user", ["Yes, once BBP-14 merges."]],
      ["desk", ["0.57.0 is out."]],
    ],
  );
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer while a question's card the manager asked holds the user's turn still carries the news kept meanwhile, in one message; nothing is left as the card settles", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, chatThreadId, waiting, idOf } = chat;
  await dispatched(chat);
  await kit.call("crew_ask_user", { question: "Digest at 09:00 or 17:00?", options: ["09:00", "17:00"] }, workThreadId);
  await settled();

  await kit.call("crew_reply", { summary: "I asked when." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  await kit.tick();
  await settled();
  const answer = `I asked when.\n\n::rm-notes{ids="${[idOf("I asked when."), idOf("BBP-14's CI is green."), idOf("0.57.0 is out.")].join(",")}"}`;
  assert.deepEqual(waiting(), []);
  assert.deepEqual(shownTurns(chat).slice(1), [{ by: "user", messages: [answer], ended: false }], "the news under the answer, while the card still holds the turn");
  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();

  assert.deepEqual(shownTurns(chat).slice(1), [{ by: "user", messages: [answer], ended: true }], "the card's turn closes with nothing more");
  assert.deepEqual(kit.desks.problems(), []);
});

test("news kept while the user's message is read stays kept under the card the manager asked meanwhile; as that work turn ends with the question as its answer, it goes out above the card at once", async () => {
  const chat = await twoWaiting();
  const { kit, workThreadId, waiting } = chat;
  await dispatched(chat);
  await kit.call("crew_ask_user", { question: "Digest at 09:00 or 17:00?", options: ["09:00", "17:00"] }, workThreadId);
  await settled();
  await kit.tick();
  await settled();
  assert.deepEqual(waiting(), ["0.57.0 is out.", "BBP-14's CI is green."], "the user's message still waits on its answer");

  await kit.idle(workThreadId, "I asked when.");
  await settled();

  assert.deepEqual(waiting(), []);
  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages, ended }) => [by, messages.map(lead), ended]),
    [["user", ["0.57.0 is out."], false]],
    "no fallback, as the question spoke for the turn; the news above the card, which still holds the turn",
  );
  assert.deepEqual(kit.desks.problems(), []);
});

test("a closing delivery whose second message fails to post shows the first once and leaves the second waiting; the tick posts it once", async () => {
  const chat = await chatting();
  const { kit, db, workThreadId, waiting, idOf } = chat;
  await chat.wake(10, { summary: "BBP-12 merged." });
  await keptWhileAsked(chat, [
    { summary: "BBP-9 failed twice.", now: true },
    { summary: "BBP-4 needs your call.", now: true },
  ]);
  await dispatched(chat);
  const restore = failWrites(db, "UPDATE", "chat_notes", `NEW.id = '${idOf("BBP-4 needs your call.")}'`);

  await kit.call("crew_reply", { summary: "All green but BBP-9." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(waiting(), ["BBP-4 needs your call."], "the first posted, the second waits");

  restore();
  await kit.tick();
  await settled();
  assert.deepEqual(waiting(), []);
  assert.deepEqual(
    shownTurns(chat).slice(1).map(({ by, messages }) => [by, messages.map(lead)]),
    [
      ["user", ["All green but BBP-9."]],
      ["desk", ["BBP-9 failed twice."]],
      ["desk", ["BBP-4 needs your call."]],
    ],
    "each once",
  );
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer whose emit throws, or whose news stamp fails, leaves the reply unrecorded and the news waiting; the manager's retry posts both in one message", async () => {
  const chat = await twoWaiting();
  const { kit, db, workThreadId, chatThreadId, coordinatorId, waiting, idOf } = chat;
  // why counted in the store: a reply recorded for the work turn would refuse the retry as already said.
  const replied = () => db.prepare("SELECT COUNT(*) FROM chat_replies").pluck().get();
  await dispatched(chat);
  const before = replied();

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
