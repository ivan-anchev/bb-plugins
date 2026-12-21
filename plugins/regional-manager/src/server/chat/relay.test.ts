import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryStorage } from "../memory-storage.ts";
import { bbHttpError, coordinating, harness, isRefusal, newThreadRequest, settled, textOf } from "../test-harness.ts";
import { idsOfDirective, type NoteId } from "../../model/chat/note.ts";
import { asShown, type ShownTurn } from "./fake-desk.ts";

const OPENED = "I'll talk with you here from now on. My history, and what I do between your messages, stay in my work thread: open it with Work thread, above the composer.";
const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";

/** A started Claude Code manager with its chat on, idle, and read by the user: its work thread read the update that says so. */
async function chatting() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.readChat(chatThreadId);
  /** The chat's turns after its first, which only says it opened. */
  const turns = (): ShownTurn[] => kit.desks.turns(chatThreadId).slice(1);
  /** The user sends `text`, and whatever the relay does with it has run. */
  const send = async (text: string, ...attached: { type: "localImage" | "localFile"; path: string }[]) => {
    await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }, ...attached]);
    await settled();
  };
  const reply = async (text: string) => textOf(await kit.call("crew_reply", { summary: text }, workThreadId));
  /** The work thread's turn ends with `lastWords` as its final text, and the relay has run on it. */
  const workEnds = async (lastWords: string | null) => {
    await kit.idle(workThreadId, lastWords);
    await settled();
  };
  /** A minute on, a wake from the plugin starts a work turn. */
  const wake = async () => {
    kit.clock.now += 60_000;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    await settled();
  };
  return { kit, coordinatorId, workThreadId, chatThreadId, turns, send, reply, workEnds, wake };
}

const answered = (user: string, messages: string[], end: ShownTurn["end"] = { status: "completed", error: null }) => ({ by: "user", user: [user], messages, end });
/** The note ids the chat's messages name in their Details rows, in order. */
const idsIn = (turns: ShownTurn[]): NoteId[] => turns.flatMap(({ messages }) => messages.flatMap(({ text }) => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(text)?.[1])));
const textsOf = (turns: ShownTurn[]) => turns.map(({ by, user, messages, end }) => ({ by, user, messages: messages.map(({ text }) => asShown(text)), end }));
/** The turns as textsOf gives them, each message by its first paragraph: a note's summary, without the directive line news always carries. */
const leadsOf = (turns: ShownTurn[]) => textsOf(turns).map((turn) => ({ ...turn, messages: turn.messages.map((text) => text.split("\n\n")[0]) }));
/** A turn of news the desk opened and closed: its messages' summaries. */
const newsTurn = (...summaries: string[]) => ({ by: "desk", user: [], messages: summaries, end: { status: "completed", error: null } });

test("turning the chat on spawns it on the desk of the manager's provider, hides the work thread, opens the manager there and wakes it with the chat's rules; again, it answers with the same chat", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });

  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });

  assert.deepEqual([kit.thread(chatThreadId).providerId, kit.thread(chatThreadId).title, kit.thread(chatThreadId).environmentId], ["rm-chat-claude-code", "Migrate the webhook service", null]);
  assert.equal(kit.thread(workThreadId).visibility, "hidden");
  assert.deepEqual([kit.store.coordinator(coordinatorId)?.threadId, kit.store.coordinator(coordinatorId)?.workThreadId], [chatThreadId, workThreadId]);
  assert.deepEqual(textsOf(kit.desks.turns(chatThreadId)), [{ by: "desk", user: [], messages: [OPENED], end: { status: "completed", error: null } }], "the spawn's own message is shown to nobody");
  assert.ok(kit.invalidated().includes("coordinators"));
  const caughtUp = textOf(await kit.call("crew_catch_up", {}, workThreadId));
  assert.match(caughtUp, /### The user gave you a chat\n\n[^\n]+ This thread becomes your work thread, where your history stays: the user can open it from the chat, but nothing you write here reaches the chat\. Your words reach them only through crew_reply\. Until your next session, these rules add "How you reach the user"[^\n]*\n\n## How you reach the user\n- This thread is your work thread\./);
  assert.match(kit.configurationFor(workThreadId, {}).instructions ?? "", /## How you reach the user/, "its next session gets the chat's rules");

  const spawned = kit.spawned();
  assert.deepEqual(await kit.rpc.setChat({ coordinatorId, on: true }), { threadId: chatThreadId });
  assert.equal(kit.spawned(), spawned, "nothing more spawned");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a message is forwarded to the work thread as sent, its image and file included; the chat shows Working until the work turn that read it ends, with the one crew_reply in it", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds } = await chatting();
  const image = { type: "localImage" as const, path: "/attachments/prj_1/shot.png" };
  const file = { type: "localFile" as const, path: "/attachments/prj_1/build.log" };

  await send("Why did BBP-3's CI fail?", image, file);
  assert.deepEqual(kit.sent().at(-1), { threadId: workThreadId, input: [{ type: "text", text: "Why did BBP-3's CI fail?", mentions: [] }, image, file], mode: "queue-if-active" });
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Why did BBP-3's CI fail?"], messages: [], end: null }], "Working");

  assert.match(await reply("A flaky test; I've asked its agent to pin it."), /^Posted in the user's chat\./);
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Why did BBP-3's CI fail?"], messages: ["A flaky test; I've asked its agent to pin it."], end: null }], "still Working: the work turn goes on");

  await workEnds("I've sent you this in your chat.");
  assert.deepEqual(textsOf(turns()), [answered("Why did BBP-3's CI fail?", ["A flaky test; I've asked its agent to pin it."])], "the text after crew_reply is never posted");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a second crew_reply in one work turn is refused and shows nothing; the next work turn may reply again", async () => {
  const { kit, turns, send, reply, workEnds, wake } = await chatting();
  await send("Status?");
  await reply("All green.");

  const second = await kit.call("crew_reply", { summary: "Also, BBP-4 merged." }, kit.store.coordinators()[0]?.workThreadId ?? "");
  assert.ok(isRefusal(second));
  assert.match(textOf(second), /you already replied this turn/);
  await workEnds(null);
  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);

  await wake();
  assert.match(await reply("BBP-4 merged."), /^Sent/, "the user read the answer, so news goes out at once");
  assert.equal(turns().length, 2);
});

test("crew_reply on a wake, with no message of the user's open and the chat read, posts a turn of its own; a wake with no crew_reply shows nothing at all", async () => {
  const { kit, turns, reply, workEnds, wake } = await chatting();

  await wake();
  await workEnds("Nothing changed for the user.");
  assert.deepEqual(turns(), [], "a quiet wake leaves no row");

  await wake();
  await reply("[BBP-12](/plugins/regional-manager/regional-managers/issue/x/BBP-12) passed. Merging is yours.");
  assert.deepEqual(leadsOf(turns()), [newsTurn("[BBP-12](/plugins/regional-manager/regional-managers/issue/x/BBP-12) passed. Merging is yours.")]);
  await workEnds("Sent.");
  assert.equal(turns().length, 1, "the wake's end adds nothing");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a message's work turn that ends with neither crew_reply nor crew_end_turn posts its last words; with none, one notice pointing at the work thread; crew_end_turn posts nothing", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();

  await send("What's next?");
  await workEnds("Next is BBP-5's review.");
  await send("And after?");
  await workEnds(null);
  await send("Thanks");
  await kit.call("crew_end_turn", { reason: "Thanks needs no answer" }, workThreadId);
  await workEnds("Ok.");

  assert.deepEqual(textsOf(turns()), [answered("What's next?", ["Next is BBP-5's review."]), answered("And after?", [NO_WORDS]), answered("Thanks", [])]);
});

test("a message queued behind a wake waits in the chat turn: the wake's news waits too, the work turn that reads the message answers it, and the news goes out as that turn closes", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = await chatting();
  await wake();

  await send("Is BBP-2 blocked?");
  const [queued] = kit.queued(workThreadId);
  assert.ok(queued !== undefined, "the message waits behind the wake");
  assert.match(await reply("BBP-7 passed."), /^Kept/);
  await workEnds("Done with the wake.");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?"], messages: [], end: null }], "still Working: the message isn't read yet, and the news waits for its turn to close");

  await kit.dispatch(queued);
  await settled();
  await workEnds("No: its dependency closed.");
  assert.deepEqual(leadsOf(turns()), [answered("Is BBP-2 blocked?", ["No: its dependency closed."])], "the news waits 2.5 s after the answer's turn ends, so each pushes");
  await kit.elapse(2_500);
  assert.deepEqual(leadsOf(turns()), [answered("Is BBP-2 blocked?", ["No: its dependency closed."]), newsTurn("BBP-7 passed.")], "the wake's reply didn't answer the message, so the reading turn's words are posted, and the news follows");
  assert.deepEqual(kit.desks.problems(), []);
});

test("Stop while the manager reads the message stops its work turn and ends the chat's turn as interrupted", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.equal(kit.thread(workThreadId).status, "idle");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: [], end: { status: "interrupted", error: null } }]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a work turn that read the message and failed ends the chat's turn as failed, with the reason bb announced though its turn/completed gives none; bb's Continue retries that work turn by its request, whose end answers it", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, workEnds } = await chatting();
  await send("Start BBP-9");

  await kit.turnFailed(workThreadId, "Rate limited");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: [], end: { status: "failed", error: "Rate limited" } }]);

  const sends = kit.sent().length;
  await kit.desks.retry(chatThreadId);
  await settled();
  assert.equal(kit.retried().length, 1);
  assert.equal(kit.sent().length, sends, "nothing sent anew: bb retries the failed work turn");
  assert.equal(kit.thread(workThreadId).status, "active");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: [], end: null }, "Working while the retried turn runs");
  await workEnds("Started.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Started."], end: { status: "completed", error: null } });
  assert.deepEqual(kit.desks.problems(), []);
});

test("bb's Continue after a wake came since the failed message, whether the wake completed or failed, sends the user's message again as they wrote it, and its answer closes the turn", async () => {
  for (const wakeFails of [false, true]) {
    const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
    await send("Start BBP-9");
    await kit.turnFailed(workThreadId, "Rate limited");
    await wake();
    if (wakeFails) await kit.turnFailed(workThreadId, "Overloaded");
    else await workEnds("Recovered.");
    const sends = kit.sent().length;

    await kit.desks.retry(chatThreadId);
    await settled();

    assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Start BBP-9", mentions: [] }], mode: "queue-if-active" }], "the message, not the wake, goes again");
    await workEnds("Started.");
    assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Started."], end: { status: "completed", error: null } });
    assert.deepEqual(kit.desks.problems(), []);
  }
});

const failedNote = (reason: string) => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;

test("three wakes failing in a row add one row to the chat, with bb's reason; a completed work turn ends the streak, and the next failure adds another", async () => {
  const { kit, workThreadId, turns, wake, workEnds } = await chatting();

  for (const reason of ["Overloaded", "Overloaded", "Rate limited"]) {
    await wake();
    await kit.turnFailed(workThreadId, reason);
  }
  const failure = { by: "desk", user: [], messages: [failedNote("Overloaded")], end: { status: "completed", error: null } };
  assert.deepEqual(textsOf(turns()), [failure], "a row of the plugin's, not bb's failed turn, whose Continue would send the user's last message again");

  await wake();
  await workEnds("Recovered.");
  await wake();
  await kit.turnFailed(workThreadId, "Overloaded");
  assert.deepEqual(textsOf(turns()), [failure, failure]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a wake failing with the user's message queued behind it ends the chat's turn as failed with bb's reason, leaving the message in bb's queue; Continue retries the wake by its request, and the message's work turn then answers it", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  const sends = kit.sent().length;

  await kit.turnFailed(workThreadId, "Overloaded");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "failed", error: "Overloaded" } }]);
  assert.deepEqual(kit.queued(workThreadId), [queued], "bb holds a failed thread's queue, and the relay sends nothing from it");
  assert.equal(kit.thread(workThreadId).status, "error");

  await kit.desks.retry(chatThreadId);
  await settled();
  assert.equal(kit.retried().length, 1);
  assert.equal(kit.sent().length, sends, "bb retries the wake; nothing is sent anew");
  assert.equal(kit.thread(workThreadId).status, "active");
  await workEnds("Done with the wake.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: [], end: null }, "Working: the message waits behind the retried wake, whose words aren't posted");

  await kit.dispatch(queued ?? assert.fail("not queued"));
  await settled();
  await workEnds("All green.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["All green."], end: { status: "completed", error: null } });
  assert.deepEqual(kit.desks.problems(), []);
});

test("the first of two queued messages failing ends the chat's turn once, as failed, with the second still queued; after Continue both are answered, in order", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Is BBP-2 blocked?");
  await send("And BBP-3?");
  const [first, second] = kit.queued(workThreadId);
  await workEnds("Done with the wake.");
  await kit.dispatch(first ?? assert.fail("not queued"));
  await settled();

  await kit.turnFailed(workThreadId, "Rate limited");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?", "And BBP-3?"], messages: [], end: { status: "failed", error: "Rate limited" } }]);
  assert.deepEqual(kit.queued(workThreadId), [second]);

  await kit.desks.retry(chatThreadId);
  await settled();
  await workEnds("BBP-2 isn't blocked.");
  assert.equal(turns().at(-1)?.end, null, "still Working: the second message isn't read yet");
  await kit.dispatch(second ?? assert.fail("not queued"));
  await settled();
  await workEnds("BBP-3 is.");
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["BBP-2 isn't blocked.", "BBP-3 is."], end: { status: "completed", error: null } });
});

test("bb's Continue after a new message bb refused never retries an older failure, and sends nothing: it says the message never reached the manager, which takes it sent again", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");
  await kit.turnFailed(workThreadId, "Rate limited");
  kit.sends.failure = { threadId: workThreadId, error: new Error("bb is restarting"), taken: false };
  await send("Start BBP-10");
  kit.sends.failure = null;
  const sends = kit.sent().length;

  await kit.desks.retry(chatThreadId);
  await settled();

  assert.deepEqual([kit.retried(), kit.sent().length], [[], sends]);
  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Your message never reached me, so Continue sent nothing to my work thread. Send it again to pass it on."], end: { status: "completed", error: null } });
  await send("Start BBP-10");
  assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Start BBP-10", mentions: [] }], mode: "queue-if-active" }]);
  assert.equal(turns().at(-1)?.end, null, "Working on the message sent again");
});

test("a fallback whose last words bb can't read (413) closes the turn saying it ended without a reply, and a turn that replied never reads them", async () => {
  const { kit, turns, send, reply, workEnds } = await chatting();
  const lastWordsReads = () => kit.turnEvents.reads.filter(({ type, afterSeq }) => type === "item/completed" && afterSeq !== null).length;
  kit.turnEvents.failType = { type: "item/completed", error: bbHttpError(413, "event_data_too_large", "Event data too large") };

  await send("Status?");
  await workEnds("All green.");
  assert.deepEqual(textsOf(turns()), [answered("Status?", [NO_WORDS])]);

  kit.turnEvents.failType = null;
  const reads = lastWordsReads();
  await send("And BBP-3?");
  await reply("BBP-3 is blocked.");
  await workEnds("I told the user.");
  assert.equal(lastWordsReads(), reads, "the reply answered it, so its last words are never read");
  assert.deepEqual(textsOf(turns()).at(-1), answered("And BBP-3?", ["BBP-3 is blocked."]));
});

type Chatting = Awaited<ReturnType<typeof chatting>>;
type Kit = Chatting["kit"];
/** The reads the relay makes of bb as it settles a chat: each kind's next reads fail as listed (null: that one answers). */
const failingReads = {
  status: (kit: Kit, failures: (Error | null)[]) => void (kit.threadReads.failNext = failures),
  queue: (kit: Kit, failures: (Error | null)[]) => void (kit.queueReads.failNext = failures),
  events: (kit: Kit, failures: (Error | null)[]) => void (kit.turnEvents.failNext = failures),
};
/** How many reads of each kind the relay has made so far. */
const readsOf = (kit: Kit): Record<keyof typeof failingReads, number> => ({ status: kit.threadReads.made, queue: kit.queueReads.made, events: kit.turnEvents.reads.length });
/**
 * Ways the work thread moves while the user's message is open: a setup, then its steps, each one
 * signal of bb's that the relay settles the chat on, which one of bb's reads may fail through.
 */
const signalled: { name: string; setup(chat: Chatting): Promise<void>; steps: ((chat: Chatting) => Promise<void>)[] }[] = [
  {
    name: "a wake fails with the user's message queued",
    setup: async ({ wake, send }) => {
      await wake();
      await send("Status?");
    },
    steps: [({ kit, workThreadId }) => kit.turnFailed(workThreadId, "Overloaded")],
  },
  {
    name: "bb sends the user's queued message, and its turn ends",
    setup: async ({ wake, send, workEnds }) => {
      await wake();
      await send("Status?");
      await workEnds("Done with the wake.");
    },
    steps: [
      async ({ kit, workThreadId }) => {
        await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
        await settled();
      },
      ({ workEnds }) => workEnds("All green."),
    ],
  },
  {
    name: "the user's message's turn ends as a wake starts",
    setup: async ({ send }) => send("Status?"),
    steps: [
      async ({ kit, workThreadId }) => {
        kit.endsUnheard(workThreadId, "All green.");
        await kit.woken(workThreadId, "[Regional Manager] 1 update.");
        await kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: "All green." });
        await settled();
      },
    ],
  },
];

const readKinds = Object.keys(failingReads) as (keyof typeof failingReads)[];

for (const { name, setup, steps } of signalled) {
  test(`each read of bb failing once as ${name}: the settle it fails shows exactly what the chat showed before it; the next tick shows what a run with no failure shows`, async () => {
    const quiet = await chatting();
    await setup(quiet);
    const made: Record<keyof typeof failingReads, number>[] = [];
    for (const step of steps) {
      const before = readsOf(quiet.kit);
      await step(quiet);
      const after = readsOf(quiet.kit);
      made.push(Object.fromEntries(readKinds.map((read) => [read, after[read] - before[read]])) as Record<keyof typeof failingReads, number>);
    }
    const expected = textsOf(quiet.turns());
    for (const [at, step] of steps.entries()) {
      for (const read of readKinds) {
        for (let nth = 0; nth < (made[at]?.[read] ?? 0); nth++) {
          const chat = await chatting();
          await setup(chat);
          for (const earlier of steps.slice(0, at)) await earlier(chat);
          const before = textsOf(chat.turns());
          failingReads[read](chat.kit, [...Array<null>(nth).fill(null), new Error("bb is unreachable")]);
          await step(chat);
          failingReads[read](chat.kit, []);
          assert.deepEqual(textsOf(chat.turns()), before, `step ${at + 1}'s settle, its ${read} read ${nth + 1} failing, posts and closes nothing`);
          for (const later of steps.slice(at + 1)) await later(chat);
          await chat.kit.tick();
          assert.deepEqual(textsOf(chat.turns()), expected, `after step ${at + 1}'s ${read} read ${nth + 1} failed`);
          assert.deepEqual(stalePosts(chat), []);
        }
      }
    }
  });
}

test("a queued message bb gave up sending ends the chat's turn at the tick as failed, with bb's reason, and leaves the work thread's queue", async () => {
  const { kit, workThreadId, turns, send, wake } = await chatting();
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  kit.exhaust(queued ?? assert.fail("not queued"));

  await kit.tick();

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "failed", error: "The provider exited before the turn started" } }]);
  assert.deepEqual(kit.queued(workThreadId), []);
});

test("a nested agent's message is never posted as the manager's words: the fallback is the work turn's own last message", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  await send("Run the checks");

  kit.wrote(workThreadId, "I've asked a helper to run them.");
  kit.wrote(workThreadId, "All 40 checks passed.", { nested: true });
  await workEnds(null);

  assert.deepEqual(textsOf(turns()), [answered("Run the checks", ["I've asked a helper to run them."])]);
});

test("the fallback posts the work turn's last words, its lead under Details as written, leading spaces included, however many tool calls came after them", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  const code = "    npm test\n    npm run build";

  await send("How do I check it?");
  await workEnds(code);
  await send("And the update?");
  kit.wrote(workThreadId, "Update: the migration runs.", { tools: 150 });
  await workEnds(null);

  const [first] = idsIn(turns());
  assert.deepEqual(textsOf(turns()), [answered("How do I check it?", [`npm test npm run build\n\n::rm-notes{ids="${first}"}`]), answered("And the update?", ["Update: the migration runs."])]);
  assert.deepEqual((await kit.rpc.chatNotes({ ids: [first] }))?.message, { kind: "note", note: { id: first, visual: null, details: code }, news: null }, "the code block, as written");
});

// No path posts a wall: a user's turn that ends with no crew_reply posts the manager's words as a
// note, its first sentence with the rest under Details; or, when its crew_reply was refused and
// none accepted, what it tried to send.

const NINE_HUNDRED = `BBP-12 merged and its agent is archived. ${"The release notes list each change, and the migration runs on deploy. ".repeat(13)}`.slice(0, 900);

test("a user's turn ending with 900 characters and no crew_reply shows one message: its first sentence, and a Details row holding all 900", async () => {
  const { kit, turns, send, workEnds } = await chatting();

  await send("Where are we?");
  await workEnds(NINE_HUNDRED);

  const [id] = idsIn(turns());
  assert.deepEqual(textsOf(turns()), [answered("Where are we?", [`BBP-12 merged and its agent is archived.\n\n::rm-notes{ids="${id}"}`])]);
  assert.equal(NINE_HUNDRED.length, 900);
  assert.deepEqual((await kit.rpc.chatNotes({ ids: [id] }))?.message, { kind: "note", note: { id, visual: null, details: NINE_HUNDRED }, news: null });
  assert.deepEqual(kit.desks.problems(), []);
});

test("a user's turn whose only crew_reply was refused for length shows that call's first sentence, with its whole summary and details under Details, not the turn's last words", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  const summary = `BBP-14 can ship today, behind the flag. ${"The migration isn't reversible, so the flag stays off until the backfill ends. ".repeat(4)}`.trim();
  const details = "## Why the flag\nThe backfill takes two hours.";
  await send("Can BBP-14 ship?");

  const refused = await kit.call("crew_reply", { summary, details }, workThreadId);
  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), /^crew_reply is refused, and nothing was sent:\nsummary shows \d+ characters/);
  await workEnds("I'll answer in the chat.");

  const [id] = idsIn(turns());
  assert.deepEqual(textsOf(turns()), [answered("Can BBP-14 ship?", [`BBP-14 can ship today, behind the flag.\n\n::rm-notes{ids="${id}"}`])]);
  assert.deepEqual((await kit.rpc.chatNotes({ ids: [id] }))?.message, { kind: "note", note: { id, visual: null, details: `${summary}\n\n${details}` }, news: null });
  assert.deepEqual(kit.desks.problems(), []);
});

test("a crew_reply over 2,000 characters as written is refused, saying so, and is still what the turn's fallback posts, not its last words", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  const summary = `BBP-14 can ship today. ${"The flag stays off until the backfill ends. ".repeat(46)}`.trim();
  await send("Can BBP-14 ship?");

  const refused = await kit.call("crew_reply", { summary }, workThreadId);
  assert.ok(summary.length > 2_000);
  assert.match(textOf(refused), /^crew_reply is refused, and nothing was sent:\nsummary runs 2,\d{3} characters as written; it takes at most 2,000/);
  await workEnds("Done");

  const [id] = idsIn(turns());
  assert.deepEqual(textsOf(turns()), [answered("Can BBP-14 ship?", [`BBP-14 can ship today.\n\n::rm-notes{ids="${id}"}`])]);
  assert.deepEqual((await kit.rpc.chatNotes({ ids: [id] }))?.message, { kind: "note", note: { id, visual: null, details: summary }, news: null });
});

for (const [what, lead, first] of [
  ["a bold first sentence", "**It passed.** Deploy tomorrow.", "It passed."],
  ["a bullet before a paragraph", "- Deployment failed.\n\nRollback succeeded.", "Deployment failed."],
] as const) {
  test(`a 900-character fallback opening with ${what} leads with that first sentence alone`, async () => {
    const { kit, turns, send, workEnds } = await chatting();
    const words = `${lead}\n\n${"The canary is starting. ".repeat(40)}`.slice(0, 900);

    await send("Where are we?");
    await workEnds(words);

    const [id] = idsIn(turns());
    assert.deepEqual(textsOf(turns()), [answered("Where are we?", [`${first}\n\n::rm-notes{ids="${id}"}`])]);
    assert.deepEqual((await kit.rpc.chatNotes({ ids: [id] }))?.message, { kind: "note", note: { id, visual: null, details: words }, news: null });
  });
}

test("a turn that ends on a bb directive alone posts it as plain text, the directive itself folded under Details, where the work thread's files resolve", async () => {
  const { kit, turns, send, workEnds } = await chatting();
  const page = '::inline-vis{source="thread-storage" file="visuals/report.html"}';

  await send("Show me the report");
  await workEnds(page);

  const [id] = idsIn(turns());
  assert.deepEqual(textsOf(turns()), [answered("Show me the report", [`\\:\\:inline-vis{source="thread-storage" file="visuals/report.html"}\n\n::rm-notes{ids="${id}"}`])]);
  assert.deepEqual((await kit.rpc.chatNotes({ ids: [id] }))?.message, { kind: "note", note: { id, visual: null, details: page }, news: null });
});

test("a refused crew_reply followed by an accepted one shows only the accepted one", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds } = await chatting();
  await send("Can BBP-14 ship?");

  assert.ok(isRefusal(await kit.call("crew_reply", { summary: "- yes\n- behind the flag" }, workThreadId)));
  assert.match(await reply("Yes, behind the flag."), /^Posted/);
  await workEnds("Sent.");

  assert.deepEqual(textsOf(turns()), [answered("Can BBP-14 ship?", ["Yes, behind the flag."])]);
});

test("a wake's refused crew_reply is no answer to a message sent after it: that message's turn posts its own words", async () => {
  const { kit, workThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  assert.ok(isRefusal(await kit.call("crew_reply", { summary: "a".repeat(301) }, workThreadId)));
  await workEnds(null);

  await send("Status?");
  await workEnds("All green.");

  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
});

test("Stop that can't read the queue back after taking the message out ends the chat's turn, says what it couldn't confirm, and leaves the wake running; the wake's end then posts nothing", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Start BBP-9");
  kit.queueDeletes.lost = new Error("bb is unreachable");
  kit.queueReads.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();
  kit.queueDeletes.lost = null;
  kit.queueReads.failure = null;
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  await workEnds("Done with the wake.");

  assert.deepEqual(kit.queued(workThreadId), []);
  assert.deepEqual(textsOf(turns()), [
    { by: "user", user: ["Start BBP-9"], messages: ["I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: bb is unreachable"], end: { status: "interrupted", error: null } },
  ]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("crew_reply from a manager with no chat is refused, and its advice holds: the thread it writes in is the one the user opens", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });

  const refused = await kit.call("crew_reply", { summary: "Hello" }, threadId);
  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), /you have no chat, so the user reads you in this thread\. Write your reply here/);
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, threadId, "the user opens the manager's own thread");
  assert.doesNotMatch(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/, "its rules say it writes to the user in its thread");
});

test("a provider's own question in a chat manager's work thread is declined at once, telling it to ask with crew_ask_user leaving out issue, and its turn goes on", async () => {
  const { kit, workThreadId, send } = await chatting();
  await send("Pick the digest time for me");

  await kit.ask(workThreadId, { kind: "user_question", questions: [{ id: "q1", prompt: "09:00 or 17:00?", shortLabel: "Time", multiSelect: false, allowFreeText: true, required: true, options: [] }] });
  await settled();

  const [declined] = kit.askAnswers.answered;
  assert.equal(declined?.threadId, workThreadId);
  assert.match(declined?.freeText ?? "", /Nothing in this thread reaches the user's chat[^]*ask them with crew_ask_user, leaving out issue: it shows in their chat as a question card/);
  assert.deepEqual([kit.thread(workThreadId).hasPendingInteraction, kit.thread(workThreadId).status], [false, "active"]);
});

test("a manager with no chat keeps its provider's question for the user, who reads its thread", async () => {
  const { kit, threadId } = await coordinating({ verify: false });

  await kit.ask(threadId, { kind: "user_question", questions: [{ id: "q1", prompt: "09:00 or 17:00?", shortLabel: "Time", multiSelect: false, allowFreeText: true, required: true, options: [] }] });
  await settled();

  assert.deepEqual(kit.askAnswers.answered, []);
  assert.equal(kit.thread(threadId).hasPendingInteraction, true);
});

test("a thread the user started on a desk, no manager's chat, answers that nothing reads it, and forwards nothing", async () => {
  const { kit } = await chatting();
  const sends = kit.sent().length;

  const threadId = await kit.startedOnDesk("rm-chat-codex", "Hi");
  await settled();

  assert.deepEqual(textsOf(kit.desks.turns(threadId)), [{ by: "user", user: ["Hi"], messages: ["This thread isn't a regional manager's chat, so nothing reads what you send here. Open a manager from Regional Managers to talk to it."], end: { status: "completed", error: null } }]);
  assert.equal(kit.sent().length, sends);
  assert.deepEqual(kit.desks.problems(), []);
});

test("after the plugin reloads, a chat turn bb ended is forgotten: the next reply is a turn of its own, under a key never used before", async () => {
  const { kit, chatThreadId, turns, send, reply } = await chatting();
  await send("Status?");

  kit.reload();
  await kit.desks.recover(chatThreadId);
  await reply("All green.");

  assert.deepEqual(leadsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "interrupted", error: null } }, newsTurn("All green.")]);
  assert.deepEqual(kit.desks.reusedKeys(chatThreadId), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("crew_reply on a wake before the chat's first turn gave it a provider session is refused, since bb would drop the message, and taken once it has one", async () => {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  kit.desks.firstTurns.holding = true;
  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  const early = await kit.call("crew_reply", { summary: "Hello" }, workThreadId);
  assert.ok(isRefusal(early));
  assert.match(textOf(early), /nothing was sent: your chat hasn't opened yet[^]*Call crew_reply again in a minute with the same note\./);
  assert.deepEqual(kit.desks.turns(chatThreadId), []);

  await Promise.all(kit.desks.firstTurns.held.splice(0).map((release) => release()));
  await settled();
  await kit.readChat(chatThreadId);
  kit.clock.now += 60_000;
  assert.match(textOf(await kit.call("crew_reply", { summary: "Hello" }, workThreadId)), /^Sent/, "the refusal's advice works");
  assert.deepEqual(leadsOf(kit.desks.turns(chatThreadId)).map(({ messages }) => messages), [[OPENED], ["Hello"]]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("each reply is recorded with the work turn it was written in, and the message that started that turn, recorded just before it, where the work thread opens on it", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();
  await kit.call("crew_reply", { summary: "All green." }, workThreadId);

  const work = kit.thread(workThreadId);
  const [shown] = kit.desks.turns(chatThreadId).at(-1)?.messages ?? [];
  const rows = storage.db.prepare("SELECT r.id, chat_thread_id AS chat, work_thread_id AS work, work_turn_seq AS turn, n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id").all();
  assert.deepEqual(rows, [{ id: shown?.key, chat: chatThreadId, work: workThreadId, turn: work.turns.at(-1), anchor: (work.turns.at(-1) ?? 0) - 1 }], "the chat's message is keyed by the reply's id");
  assert.match(shown?.key ?? "", /^reply-[0-9a-f-]{36}$/);
});

test("a reply on a wake, whose message the work thread shows nobody, is anchored on its turn's last words once that turn ends, and the read of its message is refreshed; one whose turn said nothing is left unanchored, never on an earlier turn's words", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  await kit.chatOn(coordinatorId);
  const anchors = () => storage.db.prepare("SELECT n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id ORDER BY r.at, r.rowid").all();

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);
  assert.deepEqual(anchors(), [{ anchor: null }], "the wake's message isn't shown, so nothing yet");
  await kit.idle(workThreadId, "I told the user BBP-4 merged.");
  await settled();
  const [lastWords] = kit.thread(workThreadId).messages.slice(-1);
  assert.deepEqual(anchors(), [{ anchor: lastWords?.seq }]);
  const [anchored] = storage.db.prepare("SELECT id FROM chat_replies").pluck().all();
  assert.deepEqual(kit.invalidated().filter((tag) => tag.startsWith("note:")), [`note:${String(anchored)}`], "its row re-reads, and offers the action");

  kit.clock.now += 1;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-5 merged." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(anchors(), [{ anchor: lastWords?.seq }, { anchor: null }], "the wake's turn showed nothing, so it opens the work thread at its end");
  assert.deepEqual(kit.invalidated().filter((tag) => tag.startsWith("note:")), [`note:${String(anchored)}`], "a message of its own, with no anchor to refresh");

  kit.clock.now += 1;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-6 merged." }, workThreadId);
  await kit.idle(workThreadId, "I told the user BBP-6 merged.");
  await settled();
  assert.deepEqual(anchors().at(-1), { anchor: kit.thread(workThreadId).messages.at(-1)?.seq });
  const third = storage.db.prepare("SELECT id FROM chat_replies ORDER BY at DESC, rowid DESC").pluck().get();
  assert.deepEqual(kit.invalidated().filter((tag) => tag.startsWith("note:")).slice(1), [`note:${String(third)}`], "its own message re-reads, and offers the action");
});

test("Codex's own question form in a chat manager's work thread is submitted at once with the directions, which bb's Codex plugin passes to the manager", async () => {
  const { kit, workThreadId } = await chatting();

  await kit.ask(workThreadId, { kind: "plugin", title: "09:00 or 17:00?", data: { questions: [{ title: "09:00 or 17:00?", options: ["09:00", "17:00"] }, { title: "Daily?", options: null }] } }, { kind: "plugin", pluginId: "provider-codex", rendererId: "async-question" });
  await settled();

  const [answered] = kit.askAnswers.answered;
  assert.equal(answered?.how, "submit");
  assert.match(answered?.freeText ?? "", /^Nothing in this thread reaches the user's chat[^]*ask them with crew_ask_user, leaving out issue[^]*\nNothing in this thread reaches the user's chat/, "each of its two questions gets the directions");
  assert.equal(kit.thread(workThreadId).hasPendingInteraction, false);
});

test("an approval the work thread asks for is left for whoever opens it: the chat declines only questions", async () => {
  const { kit, workThreadId } = await chatting();

  await kit.ask(workThreadId, { kind: "approval", availableDecisions: ["allow_once", "deny"], reason: "It runs the tests", subject: { kind: "command", command: "npm test", cwd: null, itemId: "item_1", actions: [], sessionGrant: null } });
  await kit.ask(workThreadId, { kind: "plugin", title: "Pick a file", data: { path: "/work" } }, { kind: "plugin", pluginId: "file-picker", rendererId: "pick" });
  await settled();

  assert.deepEqual(kit.askAnswers.answered, []);
  assert.equal(kit.thread(workThreadId).hasPendingInteraction, true);
});

for (const [providerId, model, deskId] of [
  ["claude-code", "opus", "rm-chat-claude-code"],
  ["codex", "gpt-default", "rm-chat-codex"],
] as const) {
  test(`a ${providerId} manager on Max reasoning gets its chat on ${deskId}: each desk declares every level its provider runs`, async () => {
    const kit = harness();
    const { coordinatorId } = await kit.startManager("Webhooks", { request: { ...newThreadRequest("Webhooks"), providerId, model, reasoningLevel: "max" } });

    const { threadId } = await kit.rpc.setChat({ coordinatorId, on: true });

    assert.deepEqual([kit.thread(threadId).providerId, kit.thread(threadId).execution?.reasoningLevel], [deskId, "max"]);
    assert.equal(kit.store.coordinator(coordinatorId)?.threadId, threadId);
  });
}

test("a switch whose chat bb refuses to spawn leaves the manager in its own thread, on its thread rules, untold of any chat; the switch then takes once bb spawns it", async () => {
  const { kit, threadId, coordinatorId } = await coordinating({ verify: false });
  kit.spawns.answer = "refused";

  await assert.rejects(async () => kit.rpc.setChat({ coordinatorId, on: true }));
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, threadId);
  assert.equal(kit.thread(threadId).visibility, "visible");
  assert.doesNotMatch(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/);
  assert.doesNotMatch(textOf(await kit.call("crew_catch_up", {}, threadId)), /The user gave you a chat/);
  assert.match(textOf(await kit.call("crew_reply", { summary: "Hi" }, threadId)), /you have no chat, so the user reads you in this thread/);

  kit.spawns.answer = "thread";
  const { threadId: chatThreadId } = await kit.rpc.setChat({ coordinatorId, on: true });
  assert.equal(kit.store.coordinator(coordinatorId)?.threadId, chatThreadId);
  assert.match(textOf(await kit.call("crew_catch_up", {}, threadId)), /### The user gave you a chat/);
  assert.match(kit.configurationFor(threadId, {}).instructions ?? "", /## How you reach the user/);
});

test("after the plugin reloads, a chat's next message resumes its session, restored from the store, and is answered", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, reply, workEnds } = await chatting();

  kit.reload();
  await send("Status?");
  await reply("All green.");
  await workEnds(null);

  assert.deepEqual(kit.desks.sessions().filter(({ threadId }) => threadId === chatThreadId).map(({ call }) => call), ["threadStart", "threadResume"]);
  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.equal(kit.thread(workThreadId).status, "idle");
});

test("a work turn's end whose events can't be read leaves the chat's turn Working, posting nothing, until bb reads them again; a reply left unanchored is anchored at a later turn's end", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  const anchors = () => storage.db.prepare("SELECT n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id ORDER BY r.at, r.rowid").all();
  kit.clock.now += 60_000;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);

  kit.turnEvents.failure = new Error("bb is unreachable");
  await kit.idle(workThreadId, "Told the user BBP-4 merged.");
  kit.turnEvents.failure = null;
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }]);
  await settled();
  kit.turnEvents.failure = new Error("bb is unreachable");
  await kit.idle(workThreadId, "All green.");
  await settled();
  assert.deepEqual(textsOf(kit.desks.turns(chatThreadId)).at(-1), { by: "user", user: ["Status?"], messages: [], end: null }, "a failed read posts nothing and closes nothing");
  assert.deepEqual(anchors(), [{ anchor: null }]);

  kit.turnEvents.failure = null;

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(leadsOf(kit.desks.turns(chatThreadId)).slice(-2), [newsTurn("BBP-4 merged."), answered("Status?", ["All green."])], "the news went out as it was written; once bb reads again, the next signal shows the answer");
  assert.deepEqual(anchors(), [{ anchor: kit.thread(workThreadId).messages.find(({ text }) => text === "Told the user BBP-4 merged.")?.seq }]);
});

test("a work thread's turn ends announced while a reply's anchor is searched for ask for one more search, never a second at once", async () => {
  const { kit, workThreadId, wake } = await chatting();
  await wake();
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);
  const replyTurn = String(kit.thread(workThreadId).turns.at(-1));
  const searches = () => kit.turnEvents.reads.filter(({ type, afterSeq }) => type === "turn/completed" && afterSeq === replyTurn).length;
  const announced = () => kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: null });
  let release = () => {};
  kit.turnEvents.pending = new Promise<void>((resolve) => (release = resolve));

  for (let n = 0; n < 3; n++) await announced();
  await settled();
  assert.equal(searches(), 1, "one search runs while the other ends wait");
  release();
  kit.turnEvents.pending = null;
  await settled();

  assert.equal(searches(), 2, "the ends announced meanwhile asked for one more pass, which found the reply's turn still running");
});

test("an anchor search that fails while a turn's end asked for another still makes that pass, which anchors the reply", async () => {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false, storage: storage.storage });
  await kit.chatOn(coordinatorId);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId);
  kit.endsUnheard(workThreadId, "Told the user BBP-4 merged.");
  const announced = () => kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: null });
  let release = () => {};
  kit.turnEvents.pending = new Promise<void>((resolve) => (release = resolve));
  kit.turnEvents.failNext = [new Error("bb is unreachable")];

  await announced();
  await announced();
  release();
  kit.turnEvents.pending = null;
  await settled();

  const lastWords = kit.thread(workThreadId).messages.at(-1)?.seq;
  assert.deepEqual(storage.db.prepare("SELECT n.anchor_seq AS anchor FROM chat_replies r JOIN chat_notes n ON n.id = r.id").all(), [{ anchor: lastWords }]);
});

test("the previous turn's idle, delivered after the send answered \"sent\", leaves the chat's turn open and posts nothing", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  kit.endsUnheard(workThreadId, "Nothing for the user.");

  await send("Is BBP-2 blocked?");
  assert.equal(kit.sent().at(-1)?.threadId, workThreadId);
  assert.deepEqual(kit.queued(workThreadId), [], "sent at once: the wake had ended");
  await kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: "Nothing for the user." });
  await settled();
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?"], messages: [], end: null }], "still Working, and the wake's words aren't posted");

  await workEnds("No: its dependency closed.");
  assert.deepEqual(textsOf(turns()), [answered("Is BBP-2 blocked?", ["No: its dependency closed."])]);
});

test("a wake that starts the moment the reading turn ends doesn't hold the chat's turn open, and its words are never posted as the answer", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  await send("What's next?");

  kit.endsUnheard(workThreadId, "Next is BBP-5's review.");
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: "Next is BBP-5's review." });
  await settled();
  assert.deepEqual(textsOf(turns()), [answered("What's next?", ["Next is BBP-5's review."])], "closed on the reading turn's end, with its words, while the wake runs");

  await workEnds("BBP-7 passed; nothing for the user.");
  assert.equal(turns().length, 1, "the wake's end adds nothing");
});

test("two messages sent before either is read: the turn closes after the last one's work turn ends, and a wake's crew_reply meanwhile doesn't count as the answer", async () => {
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = await chatting();
  await wake();
  await send("Is BBP-2 blocked?");
  await send("And BBP-3?");
  const [first, second] = kit.queued(workThreadId);
  assert.ok(first !== undefined && second !== undefined, "both wait behind the wake");

  await reply("BBP-7 passed.");
  await workEnds("Done with the wake.");
  await kit.dispatch(first);
  await settled();
  await workEnds("BBP-2 isn't blocked.");
  assert.equal(turns()[0]?.end, null, "still Working: the second message isn't read yet");
  await kit.dispatch(second);
  await settled();
  await workEnds("BBP-3 is.");
  await kit.elapse(2_500);

  assert.deepEqual(leadsOf(turns()), [{ by: "user", user: ["Is BBP-2 blocked?", "And BBP-3?"], messages: ["BBP-2 isn't blocked.", "BBP-3 is."], end: { status: "completed", error: null } }, newsTurn("BBP-7 passed.")]);
});

test("Stop with the message still queued behind a wake takes it back from the work thread, leaves the wake running, and ends the chat's turn as stopped", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
  await wake();
  await send("Start BBP-9");
  assert.equal(kit.queued(workThreadId).length, 1);

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.queued(workThreadId), [], "taken back");
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: [], end: { status: "interrupted", error: null } }]);
  await workEnds("Done with the wake.");
  assert.equal(turns().length, 1, "the wake's end adds nothing");
  assert.deepEqual(kit.desks.problems(), []);
});

test("Stop with a queued message bb won't take back ends the chat's turn, saying the manager will still read it", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, wake } = await chatting();
  await wake();
  await send("Start BBP-9");
  kit.queueDeletes.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.equal(kit.queued(workThreadId).length, 1);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Start BBP-9"], messages: ["I couldn't take back your message from my work thread's queue, so I'll still read it."], end: { status: "interrupted", error: null } }]);
});


/**
 * The words the chat posted in a turn that a work turn wrote and ended before that chat turn opened:
 * the chat never posts any (6d). Each chat turn's opening and each work turn's words and end share
 * bb's one sequence.
 */
function stalePosts({ kit, chatThreadId, workThreadId }: Chatting): string[] {
  const opened = kit.thread(chatThreadId).turns;
  const work = kit.thread(workThreadId);
  const endOf = (seq: number): number => work.ends.find((end) => end > seq) ?? Infinity;
  return kit.desks.turns(chatThreadId).flatMap(({ messages }, turn) => {
    const stale = new Set(work.messages.filter(({ seq }) => endOf(seq) < (opened[turn] ?? 0)).map(({ text }) => asShown(text)));
    return messages.flatMap(({ text }) => (stale.has(text) ? [text] : []));
  });
}

const stopped = (user: string[], messages: string[] = []) => ({ by: "user", user, messages, end: { status: "interrupted", error: null } });

test("a message the user removes from the work thread's queue ends its chat turn as stopped, posts nothing (not the answer before it), and stops no work turn", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, workEnds, wake } = chat;
  await send("Name a tree");
  await workEnds("Compass");
  await wake();
  await send("answer with Cedar");
  const [cedar] = kit.queued(workThreadId);

  await kit.userDeletes(cedar ?? assert.fail("not queued"));
  await workEnds("Done with the wake.");
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [answered("Name a tree", ["Compass"]), stopped(["answer with Cedar"])]);
  assert.deepEqual(kit.stopRequests.asked, [], "the wake ran on");
  assert.deepEqual(stalePosts(chat), []);
});

test("Stop on a chat turn whose message the user removed from the work thread's queue, before any settle saw it ended, stops no work turn", async () => {
  const chat = await chatting();
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = chat;
  await send("Name a tree");
  await workEnds("Compass");
  await wake();
  await send("answer with Cedar");
  kit.threadReads.failure = new Error("bb is unreachable");
  await kit.userDeletes(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  assert.equal(turns().at(-1)?.end, null, "no settle read the work thread");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()).at(-1), stopped(["answer with Cedar"]));
  assert.deepEqual(stalePosts(chat), []);
});

test("a queued message bb has claimed, so its queue hides it, leaves the chat Working through a tick on the idle work thread, posting nothing; its answer then closes the turn", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  await workEnds("Done with the wake.");

  kit.claim(queued ?? assert.fail("not queued"));
  await kit.tick();
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: null }]);

  await kit.dispatch(queued);
  await settled();
  await reply("All green.");
  await workEnds("Told the user.");
  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.deepEqual(stalePosts(chat), []);
});

for (const idleFirst of [false, true]) {
  test(`two messages, the first's work turn ending with no crew_reply ${idleFirst ? "and its end settled" : "and the second's request recorded"} before ${idleFirst ? "the second's request is recorded" : "that end is settled"}: the first's last words, then the second's`, async () => {
    const chat = await chatting();
    const { kit, workThreadId, turns, send, workEnds } = chat;
    await send("Is BBP-2 blocked?");
    await send("And BBP-3?");
    const [second] = kit.queued(workThreadId);

    if (idleFirst) await workEnds("BBP-2 isn't blocked.");
    else kit.endsUnheard(workThreadId, "BBP-2 isn't blocked.");
    await kit.dispatch(second ?? assert.fail("not queued"));
    await settled();
    if (!idleFirst) await kit.emit("thread.idle", { thread: { id: workThreadId, originPluginId: "regional-manager", environmentId: kit.thread(workThreadId).environmentId }, lastAssistantText: "BBP-2 isn't blocked." });
    await settled();
    await workEnds("BBP-3 is.");

    assert.deepEqual(textsOf(turns()), [answered("Is BBP-2 blocked?", ["BBP-2 isn't blocked.", "BBP-3 is."])].map((turn) => ({ ...turn, user: ["Is BBP-2 blocked?", "And BBP-3?"] })));
    assert.deepEqual(stalePosts(chat), []);
  });
}

test("a reply that arrives before any settle saw its message's dispatch is shown once, and the turn's end adds no \"ended without a reply\"", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Status?");
  const [queued] = kit.queued(workThreadId);
  await workEnds("Done with the wake.");

  await kit.dispatch(queued ?? assert.fail("not queued"), { silently: true });
  await reply("All green.");
  await kit.emit("message.dispatched", { entry: { id: queued, threadId: workThreadId } });
  await settled();
  await workEnds(null);

  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("a wake failing with a message queued, then Continue, whose retry bb queues and gives up on: the chat's turn ends failed with bb's reason", async () => {
  const chat = await chatting();
  const { kit, workThreadId, chatThreadId, turns, send, wake } = chat;
  await wake();
  await send("Status?");
  await kit.turnFailed(workThreadId, "Overloaded");
  kit.retryDeliveries.queued = true;

  await kit.desks.retry(chatThreadId);
  await settled();
  const [message, retry] = kit.queued(workThreadId);
  assert.ok(message !== undefined && retry !== undefined, "the retry waits in the queue");
  assert.equal(turns().at(-1)?.end, null, "Working on Continue");
  kit.exhaust(retry);
  await kit.tick();

  assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: [], end: { status: "failed", error: "The provider exited before the turn started" } });
  assert.deepEqual(stalePosts(chat), []);
});

test("a work thread whose 100 latest requests bb refuses as too large (413): a wake failing ahead of a queued message still ends the turn failed with bb's announced reason, and no read asks for more than 10 requests", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, wake } = chat;
  await wake();
  await send("Status?");
  kit.turnEvents.tooLarge = { threadId: workThreadId, limit: 10 };

  await kit.turnFailed(workThreadId, "Overloaded");

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: { status: "failed", error: "Overloaded" } }]);
  const requestReads = kit.turnEvents.reads.filter(({ threadId, type }) => threadId === workThreadId && type === "client/turn/requested");
  assert.ok(requestReads.length > 0);
  assert.deepEqual(requestReads.filter(({ limit }) => limit === null || limit > 10), []);
});

test("two chats, the first one's work thread unreadable: the tick still settles the second", async () => {
  const { kit, workThreadId, send } = await chatting();
  const { threadId: otherWork } = await kit.startManager("Ship the digest", { verify: false });
  const other = kit.store.roleOfThread(otherWork);
  assert.equal(other?.kind, "coordinator");
  const otherChat = await kit.chatOn(other.coordinatorId);
  await send("Status?");
  await kit.desks.send(otherChat, [{ type: "text", text: "Digest?", mentions: [] }]);
  await settled();

  kit.threadReads.byThread.set(workThreadId, new Error("bb is unreachable"));
  kit.endsUnheard(otherWork, "The digest shipped.");
  await kit.tick();

  assert.deepEqual(textsOf(kit.desks.turns(otherChat).slice(1)), [answered("Digest?", ["The digest shipped."])]);
});

test("Stop while the manager reads one message and a second waits queued, with bb unable to confirm the queue: the work turn stops, and the chat says what it couldn't confirm", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");
  await send("And BBP-10");
  kit.queueDeletes.failure = new Error("bb is unreachable");
  kit.queueReads.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, [workThreadId]);
  assert.equal(kit.thread(workThreadId).status, "idle");
  assert.deepEqual(textsOf(turns()), [stopped(["Start BBP-9", "And BBP-10"], ["I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: bb is unreachable"])]);
});

test("Send now on the chat's queued message in the work thread's queue, which bb steers into the running wake: the wake's reply answers it, once", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Which tree did I name last?");

  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"), { steer: true });
  await settled();
  await reply("You last named Oak.");
  await workEnds("You last named Oak.");
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [answered("Which tree did I name last?", ["You last named Oak."])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("Send now on the chat's queued message once the wake ended: it is answered once", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("Status?");
  await workEnds("Done with the wake.");

  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  await settled();
  await reply("All green.");
  await workEnds("Told the user.");
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("a message held in the queue after an earlier one was steered into a running turn and answered: its turn posts only its own answer, nothing of the earlier turn's", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds, wake } = chat;
  await wake();
  await send("first");
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"), { steer: true });
  await settled();
  await reply("Compass");
  await workEnds("old work detail");
  kit.sends.held.add(workThreadId);

  await send("second");
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  await settled();
  await reply("Cedar");
  await workEnds("new work detail");

  assert.deepEqual(textsOf(turns()), [answered("first", ["Compass"]), answered("second", ["Cedar"])]);
  assert.deepEqual(stalePosts(chat), []);
});

test("Stop after the message's work turn ended, its end unread as bb's status read failed, and a wake started: the wake runs on, and the chat shows the turn's words", async () => {
  const chat = await chatting();
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = chat;
  await send("first");
  kit.threadReads.failNext = [new Error("bb is unreachable")];
  await workEnds("first words");
  await wake();
  assert.equal(turns().at(-1)?.end, null, "Working: no settle read the turn's end");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()), [answered("first", ["first words"])]);
});

test("a second message's reply, before its dispatch is heard and with the first's end unread once, comes after the first message's words", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, reply, workEnds } = chat;
  await send("first");
  await send("second");
  const [second] = kit.queued(workThreadId);
  kit.threadReads.failNext = [new Error("bb is unreachable")];
  await workEnds("first words");

  await kit.dispatch(second ?? assert.fail("not queued"), { silently: true });
  await reply("second answer");
  await kit.emit("message.dispatched", { entry: { id: second, threadId: workThreadId } });
  await settled();
  await workEnds(null);
  await kit.tick();

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["first", "second"], messages: ["first words", "second answer"], end: { status: "completed", error: null } }]);
  assert.deepEqual(stalePosts(chat), []);
});

test("Send now on a second message while the first's work turn runs, and that shared turn ending with no crew_reply: its words are posted once", async () => {
  const chat = await chatting();
  const { kit, workThreadId, turns, send, workEnds } = chat;
  await send("first");
  await send("second");

  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("not queued"), { steer: true });
  await settled();
  await workEnds("shared answer");

  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["first", "second"], messages: ["shared answer"], end: { status: "completed", error: null } }]);
});

test("Stop with bb's queue unreachable, after the first message's turn ended unread and a wake started: no stop reaches the wake, the chat says what it couldn't confirm, and the turn ends stopped", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = await chatting();
  await send("first");
  await send("second");
  kit.queueReads.failure = new Error("queue unavailable");
  kit.queueDeletes.failure = new Error("queue unavailable");
  kit.threadReads.failNext = [new Error("bb is unreachable")];
  await workEnds("first words");
  await wake();

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs on");
  assert.deepEqual(textsOf(turns()).at(-1), stopped(["first", "second"], ["I couldn't confirm that I took back your message from my work thread's queue, so I may still read it: queue unavailable"]));
});

test("Stop as bb has given up on the first of two queued messages: the second is taken back too, and nothing runs after", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds, wake } = await chatting();
  await wake();
  await send("first");
  await send("second");
  await workEnds("Done with the wake.");
  kit.exhaust(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.queued(workThreadId), []);
  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "idle");
});

test("Stop as bb has given up on an older queued message while the work turn reads a newer one: that work turn stops", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds, wake } = await chatting();
  await wake();
  await send("first");
  await workEnds("Done with the wake.");
  kit.exhaust(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  await send("second");
  assert.equal(kit.thread(workThreadId).status, "active", "bb sent the second at once");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, [workThreadId]);
  assert.equal(kit.thread(workThreadId).status, "idle");
});

test("Stop as bb has given up on a queued message it then refuses to delete: the chat says it couldn't take that message out of the work thread's queue", async () => {
  const { kit, workThreadId, chatThreadId, turns, send, workEnds, wake } = await chatting();
  await wake();
  await send("first");
  await workEnds("Done with the wake.");
  kit.exhaust(kit.queued(workThreadId)[0] ?? assert.fail("not queued"));
  kit.queueDeletes.failure = new Error("bb is unreachable");

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.equal(kit.queued(workThreadId).length, 1);
  assert.deepEqual(textsOf(turns()), [
    { by: "user", user: ["first"], messages: [], end: { status: "failed", error: "The provider exited before the turn started" } },
    { by: "desk", user: [], messages: ["bb gave up sending your message, and I couldn't take it out of my work thread's queue: bb is unreachable"], end: { status: "completed", error: null } },
  ]);
});

test("bb's Continue in a chat whose requests bb answers only one at a time (8 MiB): it reads the Continue's request alone, and the message it re-submits only when it sends it again", async () => {
  for (const movedOn of [false, true]) {
    const { kit, workThreadId, chatThreadId, turns, send, wake, workEnds } = await chatting();
    await send("Start BBP-9");
    await kit.turnFailed(workThreadId, "Rate limited");
    if (movedOn) {
      await wake();
      await workEnds("Recovered.");
    }
    kit.turnEvents.tooLarge = { threadId: chatThreadId, limit: 1 };
    const chatReads = () => kit.turnEvents.reads.filter(({ threadId, type }) => threadId === chatThreadId && type === "client/turn/requested").length;
    const before = chatReads();
    const sends = kit.sent().length;

    await kit.desks.retry(chatThreadId);
    await settled();

    assert.equal(chatReads() - before, movedOn ? 2 : 1, movedOn ? "the Continue's request, then the message it re-submits" : "the Continue's request alone");
    if (movedOn) assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Start BBP-9", mentions: [] }], mode: "queue-if-active" }]);
    else assert.equal(kit.retried().length, 1);
    await workEnds("Started.");
    assert.deepEqual(textsOf(turns()).at(-1), { by: "desk", user: [], messages: ["Started."], end: { status: "completed", error: null } });
  }
});

test("a wake failing in a quiet chat whose latest request bb refuses as too large (413) still adds bb's announced reason", async () => {
  const { kit, workThreadId, turns, wake } = await chatting();
  await wake();
  kit.turnEvents.tooLarge = { threadId: workThreadId, limit: 0 };

  await kit.turnFailed(workThreadId, "Overloaded");

  assert.deepEqual(textsOf(turns()), [{ by: "desk", user: [], messages: [failedNote("Overloaded")], end: { status: "completed", error: null } }]);
});

test("a short message after a request bb refuses to read as too large (413) is still passed on to the work thread", async () => {
  const { kit, workThreadId, turns, send } = await chatting();
  kit.turnEvents.tooLarge = { threadId: workThreadId, limit: 0 };
  const sends = kit.sent().length;

  await send("Status?");

  assert.deepEqual(kit.sent().slice(sends), [{ threadId: workThreadId, input: [{ type: "text", text: "Status?", mentions: [] }], mode: "queue-if-active" }]);
  assert.deepEqual(textsOf(turns()), [{ by: "user", user: ["Status?"], messages: [], end: null }]);
});

test("a fallback reads its work turn's end once: the walk's read carries it to the last words", async () => {
  const { kit, workThreadId, turns, send, workEnds } = await chatting();
  await send("Status?");
  const ends = () => kit.turnEvents.reads.filter(({ threadId, type }) => threadId === workThreadId && type === "turn/completed").length;
  const before = ends();

  await workEnds("All green.");

  assert.deepEqual(textsOf(turns()), [answered("Status?", ["All green."])]);
  assert.equal(ends() - before, 1);
});

test("Stop while bb can't read the work thread's requests: no stop reaches the work thread, and the chat says it couldn't confirm what the work turn reads", async () => {
  const { kit, workThreadId, chatThreadId, turns, send } = await chatting();
  await send("Start BBP-9");
  kit.turnEvents.failType = { type: "client/turn/requested", error: new Error("bb is unreachable") };

  await kit.desks.stop(chatThreadId);
  await settled();

  assert.deepEqual(kit.stopRequests.asked, []);
  assert.equal(kit.thread(workThreadId).status, "active", "left running");
  assert.deepEqual(textsOf(turns()), [stopped(["Start BBP-9"], ["I couldn't confirm whether my work turn is reading your message, so I left it running: bb is unreachable"])]);
});

test("a quiet wake failing with its reason only in its turn's end, after an earlier failure and a recovery, shows its own reason, never the earlier one", async () => {
  const { kit, workThreadId, turns, wake, workEnds } = await chatting();
  await wake();
  await kit.turnFailed(workThreadId, "Quota exceeded");
  await wake();
  await workEnds("Recovered.");
  await wake();

  await kit.turnFailed(workThreadId, "Disconnected", { inEnd: true });

  assert.deepEqual(textsOf(turns()), [failedRow("Quota exceeded"), failedRow("Disconnected")]);
});

const failedRow = (reason: string) => ({ by: "desk", user: [], messages: [failedNote(reason)], end: { status: "completed", error: null } });
