import assert from "node:assert/strict";
import { test } from "node:test";
import { idsInMessage } from "../../../model/chat/note.ts";
import { coordinating, harness, ISSUE, issueIn, newThreadRequest, settled, textOf } from "../../test-harness.ts";

// Show in work thread: each message the manager writes in its chat opens its hidden work thread at
// the work turn that wrote it; a message of news opens the turn that wrote its first paragraph,
// however many rows joined it since, and each row's updates their own. Driven as bb drives the plugin: the user sends in the chat, a work turn calls crew_reply
// or ends with words, a wake writes news, and the app asks where a message of the chat opens, by the
// seq bb gives that message.

const MINUTE = 60_000;

/** A started manager with its chat on, read by the user, and what the tests do in it. */
async function chatting() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.readChat(chatThreadId);
  /** The chat's messages after its opening line, each with the seq bb records it under. */
  const messages = () => kit.desks.turns(chatThreadId).slice(1).flatMap((turn) => turn.messages);
  /** Where Show in work thread opens on the chat's message at `seq`. */
  const opensAt = (seq: number) => kit.rpc.workTurnOfMessage({ threadId: chatThreadId, messageSeq: seq });
  /** The user sends `text`; the seq of the request the work thread shows for it. */
  const send = async (text: string): Promise<number> => {
    await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }]);
    await settled();
    return (kit.thread(workThreadId).turns.at(-1) ?? 0) - 1;
  };
  /** The work turn ends with `words` as its last message (null: none), and the relay has run on it; the seq of those words. */
  const workEnds = async (words: string | null): Promise<number | undefined> => {
    await kit.idle(workThreadId, words);
    await settled();
    return kit.thread(workThreadId).messages.find(({ text }) => text === words)?.seq;
  };
  /** `minutes` pass, then a wake's turn writes `note` with crew_reply and ends with `words`; the seq of those words. */
  const wake = async (minutes: number, note: { summary: string; about?: string }, words: string) => {
    kit.clock.now += minutes * MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    assert.match(textOf(await kit.call("crew_reply", note, workThreadId)), /^(Sent|Added|Kept)/u);
    return workEnds(words);
  };
  return { kit, workThreadId, chatThreadId, messages, opensAt, send, workEnds, wake };
}

test("each reply opens the work thread at the user's message its turn read: two replies, each at its own", async () => {
  const { kit, workThreadId, messages, opensAt, send, workEnds } = await chatting();
  const first = await send("Status?");
  await kit.call("crew_reply", { summary: "All green." }, workThreadId);
  await workEnds("Replied.");
  const second = await send("And BBP-4?");
  await kit.call("crew_reply", { summary: "BBP-4 merged.", details: "## Why\nIts CI passed." }, workThreadId);
  await workEnds("Replied again.");

  const [green, merged] = messages();
  assert.deepEqual([green?.text.split("\n\n")[0], merged?.text.split("\n\n")[0]], ["All green.", "BBP-4 merged."]);
  assert.deepEqual(await opensAt(green?.seq ?? 0), { workThreadId, messageSeq: first }, "a summary alone, its line naming it");
  assert.deepEqual(await opensAt(merged?.seq ?? 0), { workThreadId, messageSeq: second }, "one with details");
  assert.notEqual(first, second);
});

test("a fallback opens at the words it posts; the plugin's own lines open the work thread unanchored", async () => {
  const { kit, chatThreadId, workThreadId, messages, opensAt, send, workEnds } = await chatting();
  await send("What's next?");
  const words = await workEnds("Next is BBP-5's review.");
  await send("And after?");
  await workEnds(null);

  const [fallback, notice] = messages();
  assert.equal(fallback?.text.split("\n\n")[0], "Next is BBP-5's review.");
  assert.deepEqual(await opensAt(fallback?.seq ?? 0), { workThreadId, messageSeq: words ?? assert.fail("no words recorded") });
  assert.match(notice?.text ?? "", /^I ended that turn without a reply\./);
  assert.deepEqual(await opensAt(notice?.seq ?? 0), { workThreadId, messageSeq: null }, "the no-reply notice");
  const [opening] = kit.desks.turns(chatThreadId)[0]?.messages ?? [];
  assert.deepEqual(await opensAt(opening?.seq ?? 0), { workThreadId, messageSeq: null }, "the chat's opening line");
});

test("a turn whose crew_reply was refused, and that sent none, posts what it tried, opening at the user's message that turn read", async () => {
  const { kit, workThreadId, messages, opensAt, send, workEnds } = await chatting();
  const asked = await send("Why did CI fail?");
  const refused = textOf(await kit.call("crew_reply", { summary: `A flaky test. ${"More words. ".repeat(20)}` }, workThreadId));
  assert.match(refused, /shows \d+ characters/u);
  await workEnds("Tried to reply.");

  const [tried] = messages();
  assert.match(tried?.text ?? "", /^A flaky test\./u);
  assert.deepEqual(await opensAt(tried?.seq ?? 0), { workThreadId, messageSeq: asked });
});

test("a message that three wakes' rows joined opens at the turn that wrote its first paragraph; each row's updates, the one it replaced included, open at their own", async () => {
  const { kit, workThreadId, messages, opensAt, wake } = await chatting();
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  const [merged, ci, handoff] = [await filed("Merge"), await filed("CI"), await filed("Handoff")];
  const told = await wake(10, { summary: `${merged} merged.`, about: merged }, "Told the user it merged.");
  const running = await wake(10, { summary: `${ci}'s CI is running.`, about: ci }, "CI is running.");
  const handedOff = await wake(10, { summary: `${handoff} handed off.`, about: handoff }, "Handoff noted.");
  const green = await wake(10, { summary: `${ci}'s CI is green.`, about: ci }, "CI is green.");

  assert.equal(messages().length, 1, "the three joined the first as rows");
  const batch = messages().at(-1) ?? assert.fail("no message sent");
  const read = await kit.rpc.chatNotes({ ids: idsInMessage(batch.text) });
  const rows = read?.message.kind === "batch" ? read.message.rows : assert.fail("not a batch");
  assert.deepEqual(
    rows.map(({ latest, earlier }) => [latest.summary, latest.opensAt, earlier.map(({ summary, opensAt: at }) => [summary, at])]),
    [
      [`${ci}'s CI is green.`, green, [[`${ci}'s CI is running.`, running]]],
      [`${handoff} handed off.`, handedOff, []],
      [`${merged} merged.`, told, []],
    ],
  );
  assert.deepEqual(await opensAt(batch.seq), { workThreadId, messageSeq: told }, "the turn that wrote its first paragraph, not its newest row's");
});

test("an answer carrying the news that waited opens at the user's message its turn read; each row under it, at the wake that wrote it", async () => {
  const { kit, workThreadId, chatThreadId, messages, opensAt, workEnds, wake } = await chatting();
  await wake(10, { summary: "BBP-12 merged." }, "Told the user it merged.");
  kit.clock.now += 10 * MINUTE;
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Is BBP-15 next?", mentions: [] }]);
  await settled();
  assert.match(textOf(await kit.call("crew_reply", { summary: "0.57.0 is out.", about: "the release" }, workThreadId)), /^Kept/u, "the user's message waits on the manager, so the news waits for its answer");
  const released = await workEnds("Release noted.");
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("the user's message waits in the queue"));
  await settled();
  const asked = (kit.thread(workThreadId).turns.at(-1) ?? 0) - 1;
  await kit.call("crew_reply", { summary: "Yes, once BBP-14 merges." }, workThreadId);
  await kit.idle(workThreadId, "Replied.");
  await settled();

  const answer = messages().at(-1) ?? assert.fail("no answer");
  const read = await kit.rpc.chatNotes({ ids: idsInMessage(answer.text) });
  const rows = read?.message.kind === "answer" ? read.message.rows : assert.fail("not an answer carrying news");
  assert.deepEqual(rows.map(({ latest }) => [latest.summary, latest.opensAt]), [["0.57.0 is out.", released]]);
  assert.deepEqual(await opensAt(answer.seq), { workThreadId, messageSeq: asked }, "the answer's turn, not its first row's");
});

test("no message opens a work thread from a thread that is no manager's chat with one: its work thread, another thread, or a chat whose first message hasn't started its work thread", async () => {
  const { kit, workThreadId, messages, send } = await chatting();
  await send("Status?");
  await kit.call("crew_reply", { summary: "All green." }, workThreadId);
  const [reply] = messages();
  assert.equal(await kit.rpc.workTurnOfMessage({ threadId: workThreadId, messageSeq: reply?.seq ?? 0 }), null);
  assert.equal(await kit.rpc.workTurnOfMessage({ threadId: "thr_other", messageSeq: reply?.seq ?? 0 }), null);

  const later = harness();
  const coordinatorId = await later.createManager("Webhooks");
  const { threadId: chatThreadId } = await later.rpc.startCoordinator({ coordinatorId, request: { ...newThreadRequest("Migrate the webhook service"), sendAt: 5_000_000 } });
  await settled();
  assert.equal(await later.rpc.workTurnOfMessage({ threadId: chatThreadId, messageSeq: 1 }), null);
});

test("the plugin's pointer to a question on an issue is a message of its own, which opens the work thread unanchored; news that joins it opens at its own turn", async () => {
  const { kit, workThreadId, messages, opensAt, wake } = await chatting();
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  const [design, ci] = [await filed("Image width"), await filed("CI")];
  kit.clock.now += MINUTE;
  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Cap", "Fill"], issue: design }, workThreadId);
  await settled();
  const running = await wake(10, { summary: `${ci}'s release is out.`, about: ci }, "Release noted.");

  const [pointer, ...more] = messages();
  const read = await kit.rpc.chatNotes({ ids: idsInMessage(pointer?.text ?? "") });
  const rows = read?.message.kind === "batch" ? read.message.rows : assert.fail("the news joined no row of the pointer's message");
  assert.deepEqual(more, [], "no message of its own for the news");
  assert.deepEqual(await opensAt(pointer?.seq ?? 0), { workThreadId, messageSeq: null }, "the plugin's line opens the work thread unanchored");
  assert.deepEqual(rows.map(({ latest }) => [latest.summary.startsWith("I have a question"), latest.opensAt ?? null]), [[true, null], [false, running]], "the news's row, at its own turn");
});

test("wakes that showed nothing in their own turns open nothing of an earlier turn: their batch's message and every row open the work thread unanchored", async () => {
  const { kit, workThreadId, messages, opensAt } = await chatting();
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  const [ci, docs] = [await filed("CI"), await filed("Docs")];
  /** A wake that writes `note` and ends with no words, as the chat's rules ask of news. */
  const quiet = async (note: { summary: string; about: string }) => {
    kit.clock.now += 10 * MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    assert.match(textOf(await kit.call("crew_reply", note, workThreadId)), /^(Sent|Added|Kept)/u);
    await kit.idle(workThreadId, null);
    await settled();
  };
  await quiet({ summary: `${ci} started.`, about: ci });
  await quiet({ summary: `${docs} is ready.`, about: docs });
  await quiet({ summary: `${ci} passed.`, about: ci });

  const batch = messages().at(-1) ?? assert.fail("no message sent");
  const read = await kit.rpc.chatNotes({ ids: idsInMessage(batch.text) });
  const rows = read?.message.kind === "batch" ? read.message.rows : assert.fail("not a batch");
  assert.deepEqual(
    rows.flatMap(({ latest, earlier }) => [latest, ...earlier].map((update) => [update.summary, "opensAt" in update])),
    [
      [`${ci} passed.`, false],
      [`${ci} started.`, false],
      [`${docs} is ready.`, false],
    ],
    "the first wake went out alone, as the user had read the chat; the two after it joined it as rows",
  );
  assert.equal(messages().length, 1);
  assert.deepEqual(await opensAt(batch.seq), { workThreadId, messageSeq: null });
});
