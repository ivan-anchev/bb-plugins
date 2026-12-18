import assert from "node:assert/strict";
import { test } from "node:test";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { failWrites } from "../../store/test-store.ts";
import { coordinating, isRefusal, settled, textOf } from "../../test-harness.ts";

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
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ messages, end }) => ({ messages: messages.map(({ text }) => text), ended: end !== null }));
  /**
   * `minutes` pass, then a wake's turn writes `note` with crew_reply and ends; what crew_reply
   * answered. As a manager does, a call refused for want of a line over the unread news is made again
   * with one: "Line: " and its summary.
   */
  const wake = async (minutes: number, note: { summary: string; now?: boolean }) => {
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
  return { kit, db: storage.db, coordinatorId, workThreadId, chatThreadId, turns, wake, read, opened, waiting };
}

const idsIn = (message: string): NoteId[] => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(message)?.[1]);
const lead = (message: string | undefined): string | undefined => message?.split("\n\n")[0];

test("with the chat read, a wake's news goes out at once as a message of its own, with its time under it", async () => {
  const { kit, turns, wake, opened } = await chatting();

  assert.match(await wake(5, { summary: "BBP-12 merged." }), /^Sent to the user's chat\./);

  assert.deepEqual(turns().map(({ messages, ended }) => [messages.map(lead), ended]), [[["BBP-12 merged."], true]]);
  const shown = await opened();
  assert.equal(shown?.kind, "note");
  assert.equal(shown?.kind === "note" ? shown.at : null, kit.clock.now, "news shows when it was written");
  assert.deepEqual(kit.desks.problems(), []);
});

test("with the user away, three wakes ten minutes apart leave one unread message, the first, and keep two, opening no turn; reading the chat sends both as one message, two rows newest first", async () => {
  const { kit, turns, wake, read, opened, waiting } = await chatting();
  const start = kit.clock.now;

  assert.match(await wake(10, { summary: "BBP-12 merged." }), /^Sent/);
  assert.match(await wake(10, { summary: "BBP-14's CI is green." }), /^Kept/);
  assert.match(await wake(10, { summary: "BBP-15 handed off." }), /^Kept/);

  assert.deepEqual(turns(), [{ messages: [turns()[0]?.messages[0] ?? ""], ended: true }], "one message, and no turn left open: the row never reads Working");
  assert.deepEqual(waiting(), ["BBP-14's CI is green.", "BBP-15 handed off."]);

  await read(5);
  assert.equal(turns().length, 2, "one more message");
  assert.equal(lead(turns()[1]?.messages[0]), "BBP-15 handed off.", "led by the newest note's summary");
  assert.deepEqual(await opened(), {
    kind: "batch",
    rows: [
      { id: idsIn(turns()[1]?.messages[0] ?? "")[0], summary: "BBP-15 handed off.", visual: null, details: null, at: start + 30 * MINUTE },
      { id: idsIn(turns()[1]?.messages[0] ?? "")[1], summary: "BBP-14's CI is green.", visual: null, details: null, at: start + 20 * MINUTE },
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
  assert.deepEqual(shown?.kind === "batch" ? shown.rows.map(({ summary }) => summary) : [], ["BBP-9 gave up after three failed checks; it needs your call.", "BBP-15 handed off.", "BBP-14's CI is green."]);
  assert.deepEqual(waiting(), []);
});

test("crew_reply's result says whether its news was sent or kept, and lists what the user hasn't read of it", async () => {
  const { wake } = await chatting();

  assert.equal(
    await wake(10, { summary: "BBP-12 merged." }),
    "Sent to the user's chat. Write nothing more here, and finish only your bookkeeping.\n\nThe user hasn't read these of yours yet, oldest first; don't say them again:\n- sent: BBP-12 merged.",
  );
  assert.equal(
    await wake(10, { summary: "BBP-14's CI is green." }),
    "Kept, not sent yet: the user hasn't read your last news, or is busy with a message or question in the chat, so this waits and goes out with the rest as one message once they read the chat. Nothing more is needed from you for it. Write nothing more here, and finish only your bookkeeping.\n\nThe user hasn't read these of yours yet, oldest first; don't say them again:\n- sent: BBP-12 merged.\n- kept: BBP-14's CI is green.",
  );
  assert.match(await wake(10, { summary: "BBP-9 needs your call.", now: true }), /\n- sent: BBP-12 merged\.\n- sent: BBP-14's CI is green\.\n- sent, now: BBP-9 needs your call\.$/);
});

test("two pieces of news back to back while the chat is read post one message and keep the second, before bb counts the first as unread", async () => {
  const { kit, workThreadId, chatThreadId, turns, waiting } = await chatting();
  kit.clock.now += MINUTE;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-12 merged." }, workThreadId)), /^Sent/);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.equal(kit.isRead(chatThreadId), true, "bb hasn't counted the first message yet");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-14 merged." }, workThreadId)), /^Kept/);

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

test("a delivery whose store write fails after its message reached bb leaves the notes waiting, and the next posts them again under the same key", async () => {
  const { kit, db, chatThreadId, turns, wake, read, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });
  await wake(10, { summary: "BBP-15 merged." });
  const restore = failWrites(db, "UPDATE", "chat_notes");

  await read(5);
  assert.equal(turns().length, 2, "the message reached bb");
  assert.deepEqual(waiting(), ["BBP-14 merged.", "BBP-15 merged."], "the stamp failed, so both still wait");

  restore();
  await kit.tick();
  assert.deepEqual(waiting(), []);
  const batch = kit.desks.turns(chatThreadId)[2]?.messages[0]?.key;
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), [batch], "posted again under its key, which bb maps back to the message it drew");
  assert.equal(turns().filter(({ messages }) => messages.length > 0).length, 2, "the batch shows once");
  assert.deepEqual(kit.desks.problems(), []);
});

test("turning the chat off drops its waiting news; what was sent stays readable", async () => {
  const { kit, coordinatorId, turns, wake, opened, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14 merged." });

  await kit.rpc.setChat({ coordinatorId, on: false });

  assert.deepEqual(waiting(), []);
  assert.equal(turns().length, 1);
  assert.equal((await opened())?.kind, "note");
});

test("a now note carrying waiting news is refused without a line, or with one that only repeats its summary, naming what to cover; a line naming them is taken", async () => {
  const { kit, workThreadId, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  assert.match(await wake(10, { summary: "BBP-14's CI is green." }), /^Kept/, "ordinary news needs no line");
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  const urgent = { summary: "BBP-9 gave up; it needs your call.", now: true };

  const missing = await kit.call("crew_reply", urgent, workThreadId);
  const echo = await kit.call("crew_reply", { ...urgent, unreadSummary: "bbp-9 gave up: it needs your call" }, workThreadId);

  for (const refused of [missing, echo]) {
    assert.ok(isRefusal(refused));
    assert.match(textOf(refused), /unreadSummary leads that message and is its push[^]*names this update first, then each kept update below\.[^]*\n- sent: BBP-12 merged\.\n- kept: BBP-14's CI is green\.$/);
  }
  assert.match(textOf(missing), /^crew_reply is refused, and nothing was sent: it has no unreadSummary\./);
  assert.match(textOf(echo), /^crew_reply is refused, and nothing was sent: its unreadSummary only repeats its summary/);
  assert.deepEqual(waiting(), ["BBP-14's CI is green."]);
  assert.match(textOf(await kit.call("crew_reply", { ...urgent, unreadSummary: "BBP-9 needs your call; BBP-14's CI is green." }, workThreadId)), /^Sent/, "the refusal's advice works");
  assert.deepEqual(waiting(), []);
});

test("a second crew_reply in a work turn that already replied is refused as such, before any line is asked for", async () => {
  const { kit, workThreadId, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14's CI is green." });
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-15 handed off." }, workThreadId);

  const second = await kit.call("crew_reply", { summary: "BBP-9 needs your call.", now: true }, workThreadId);

  assert.ok(isRefusal(second));
  assert.match(textOf(second), /you already replied this turn/);
});

test("a now note going out alone needs no line, and leads with its own summary", async () => {
  const { turns, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });

  const said = await wake(10, { summary: "BBP-9 needs your call.", now: true });

  assert.match(said, /^Sent/);
  assert.equal(lead(turns()[1]?.messages[0]), "BBP-9 needs your call.");
});

test("the user sending while news waits: the answer comes in their turn, then the news as that turn closes, and the answer's result lists the news still unread", async () => {
  const { kit, workThreadId, chatThreadId, wake, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14's CI is green." });

  kit.clock.now += MINUTE;
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await settled();
  assert.deepEqual(waiting(), ["BBP-14's CI is green."], "the read on send leaves the news for the answer's turn");
  const answer = textOf(await kit.call("crew_reply", { summary: "Yes, once BBP-14 merges." }, workThreadId));
  await kit.idle(workThreadId, null);
  await settled();

  assert.match(answer, /^Posted in the user's chat\.[^]*\n- kept: BBP-14's CI is green\.$/);
  const shown = kit.desks.turns(chatThreadId).slice(1).map(({ by, messages }) => [by, messages.map(({ text }) => lead(text))]);
  assert.deepEqual(shown, [["desk", ["BBP-12 merged."]], ["user", ["Yes, once BBP-14 merges."]], ["desk", ["BBP-14's CI is green."]]]);
  assert.deepEqual(waiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("an unreadSummary that won't show as one line is refused with its count, and nothing is kept", async () => {
  const { kit, workThreadId, waiting } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const refused = await kit.call("crew_reply", { summary: "BBP-12 merged.", unreadSummary: "a".repeat(181) }, workThreadId);

  assert.ok(isRefusal(refused));
  assert.equal(textOf(refused), "crew_reply is refused, and nothing was sent:\nunreadSummary shows 181 characters; the chat shows at most 180. Keep what needs them first and the gist of the rest, and move the rest into details.");
  assert.deepEqual(waiting(), []);
});
