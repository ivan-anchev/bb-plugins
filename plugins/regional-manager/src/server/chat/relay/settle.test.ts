import assert from "node:assert/strict";
import { test } from "node:test";
import { bbHttpError, isRefusal, settled, textOf } from "../../testing/helpers.ts";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import type { ShownTurn } from "../../testing/fake-bb/desk.ts";
import { chatting, type Chatting, answered, textsOf, leadsOf, newsTurn, stalePosts } from "../../testing/chat/relay.ts";

const NO_WORDS = "I ended that turn without a reply. What I did is in my work thread: open it with Work thread, above the composer.";

/** The note ids the chat's messages name in their Details rows, in order. */
const idsIn = (turns: ShownTurn[]): NoteId[] => turns.flatMap(({ messages }) => messages.flatMap(({ text }) => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(text)?.[1])));

const failedNote = (reason: string) => `Something in my work thread failed. Open Work thread, above the composer, to see it. bb's reason: ${reason}`;

const failedRow = (reason: string) => ({ by: "desk", user: [], messages: [failedNote(reason)], end: { status: "completed", error: null } });

type Kit = Chatting["kit"];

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
  assert.deepEqual(leadsOf(turns()), [answered("Is BBP-2 blocked?", ["No: its dependency closed."]), newsTurn("BBP-7 passed.")], "the wake's reply didn't answer the message, so the reading turn's words are posted, and the news follows");
  assert.deepEqual(kit.desks.problems(), []);
});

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

test("a wake failing in a quiet chat whose latest request bb refuses as too large (413) still adds bb's announced reason", async () => {
  const { kit, workThreadId, turns, wake } = await chatting();
  await wake();
  kit.turnEvents.tooLarge = { threadId: workThreadId, limit: 0 };

  await kit.turnFailed(workThreadId, "Overloaded");

  assert.deepEqual(textsOf(turns()), [{ by: "desk", user: [], messages: [failedNote("Overloaded")], end: { status: "completed", error: null } }]);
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
