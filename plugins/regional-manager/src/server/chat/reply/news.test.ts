import assert from "node:assert/strict";
import { test } from "node:test";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { failWrites } from "../../store/test-store.ts";
import { coordinating, settled, textOf } from "../../test-harness.ts";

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
  /** `minutes` pass, then a wake's turn writes `note` with crew_reply and ends; what crew_reply answered. */
  const wake = async (minutes: number, note: { summary: string; now?: boolean }) => {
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
  assert.equal(lead(turns()[1]?.messages[0]), "BBP-15 handed off.", "led by the newest");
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

test("a now note while news is unread and two notes wait goes out at once with both, as one message it leads, its row first", async () => {
  const { turns, wake, opened, waiting } = await chatting();
  await wake(10, { summary: "BBP-12 merged." });
  await wake(10, { summary: "BBP-14's CI is green." });
  await wake(10, { summary: "BBP-15 handed off." });

  assert.match(await wake(10, { summary: "BBP-9 gave up after three failed checks; it needs your call.", now: true }), /^Sent/);

  assert.equal(turns().length, 2);
  assert.equal(lead(turns()[1]?.messages[0]), "BBP-9 gave up after three failed checks; it needs your call.");
  const shown = await opened();
  assert.deepEqual(shown?.kind === "batch" ? shown.rows.map(({ summary }) => summary) : [], ["BBP-9 gave up after three failed checks; it needs your call.", "BBP-15 handed off.", "BBP-14's CI is green."]);
  assert.deepEqual(waiting(), []);
});

test("crew_reply's result says whether its news was sent or kept, and lists what the user hasn't read of it", async () => {
  const { wake } = await chatting();

  assert.equal(
    await wake(10, { summary: "BBP-12 merged." }),
    "Sent to the user's chat. Your turn's message is sent: write nothing more, and finish only your bookkeeping.\n\nThe user hasn't read these of yours yet, oldest first; don't say them again:\n- sent: BBP-12 merged.",
  );
  assert.equal(
    await wake(10, { summary: "BBP-14's CI is green." }),
    "Kept: the user hasn't read your last news yet, or is busy with a message or question in the chat, so this waits and goes out with the rest as one message once they read the chat. Nothing more is needed. Your turn's message is sent: write nothing more, and finish only your bookkeeping.\n\nThe user hasn't read these of yours yet, oldest first; don't say them again:\n- sent: BBP-12 merged.\n- kept: BBP-14's CI is green.",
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
