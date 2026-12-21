import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { noteIdSchema, visibleText } from "../../../model/chat/note.ts";
import { decisionIdSchema } from "../../../model/decision.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { issueLinkMarkdown } from "../../../model/issue/link/issue-link.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { coordinating, failsVerification, ISSUE, issueIn, settled, startedAgent, textOf, threadIn, toCap } from "../../test-harness.ts";
import { asShown } from "../fake-desk.ts";

// A question the user is asked on one of a chat manager's issues gets one line in the chat, the
// plugin's, pointing to it: a now note about the issue. It goes out at once as a message of its own
// (unread, so bb pushes it), even while news is unread, with nothing else in it; while the user's own
// message is being answered, it goes out as that turn closes, after the answer, still alone. A
// question answered, withdrawn or lapsed before then gets none. Driven through the relay as bb
// drives it, and asserted as bb holds the chat: every turn, every message whole, and each turn's end.

const MINUTE = 60_000;
const OPENING = "I have a question for you on ";
/** The plugin's id, as the harness loads it: an issue's link names it. */
const PLUGIN_ID = "regional-manager";
/** A turn's end as bb records one the desk completed. */
const COMPLETED = { status: "completed", error: null } as const;
const d1 = decisionIdSchema.parse("d1");

/** A started manager with its chat on, which the user read and left, and two issues on its board. */
async function chatting(options: { verify?: boolean } = {}) {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: options.verify ?? false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.readChat(chatThreadId);
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  const [design, ci] = [await filed("Image width"), await filed("CI")];
  /** The pointer's line to `question` on `issueId`. */
  const pointer = (issueId: string, question: string) => `${OPENING}${issueLinkMarkdown(PLUGIN_ID, { coordinatorId, issueId: issueIdSchema.parse(issueId) })}: ${question}`;
  /** The chat's turns after its first, which only says it opened, exactly as bb holds them: who opened each, the user's words, every message whole, and its end. */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ by, user, messages, end }) => ({ by, user, messages: messages.map(({ text }) => asShown(text)), end }));
  /** A note's id, by its summary as the store keeps it. */
  const idOf = (summary: string) => z.string().parse(storage.db.prepare("SELECT id FROM chat_notes WHERE summary = ?").pluck().get(summary));
  /** The message notes go out as: `lead`, then the directive naming each note, by its summary, row by row. */
  const message = (lead: string, ...rows: string[]) => `${lead}\n\n::rm-notes{ids="${rows.map(idOf).join(",")}"}`;
  /** crew_ask_user on `issue` from the work thread; what it answered. */
  const ask = async (issue: string, question: string) => {
    kit.clock.now += MINUTE;
    const result = textOf(await kit.call("crew_ask_user", { question, options: ["Cap", "Fill"], issue }, workThreadId));
    await settled();
    return result;
  };
  /** A wake whose turn writes `note` with crew_reply, then ends. */
  const wake = async (note: { summary: string; about?: string; now?: boolean }) => {
    kit.clock.now += MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    const said = textOf(await kit.call("crew_reply", note, workThreadId));
    await kit.idle(workThreadId, null);
    await settled();
    return said;
  };
  /** The user sends `text` in the chat. */
  const send = async (text: string) => {
    await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }]);
    await settled();
  };
  /** What the directive draws for the chat's last message. */
  const opened = async (...rows: string[]) => (await kit.rpc.chatNotes({ ids: rows.map((summary) => noteIdSchema.parse(idOf(summary))) }))?.message;
  return { kit, coordinatorId, workThreadId, chatThreadId, design, ci, pointer, turns, message, ask, wake, send, opened };
}

/** A turn the desk opened and completed, holding `messages`. */
const deskTurn = (...messages: string[]) => ({ by: "desk", user: [], messages, end: COMPLETED });

test("a question on an issue, with the user elsewhere, posts exactly one line in a turn of its own: the issue's link and the question's first sentence; the chat reads unread, so bb pushes it", async () => {
  const { kit, chatThreadId, design, pointer, turns, message, ask, opened } = await chatting();

  const said = await ask(design, "Cap images at 640px, or let them fill the column? Both keep the board readable.");

  assert.match(said, /The plugin posts one line in your chat pointing the user to it, so don't repeat it in crew_reply\./);
  const line = pointer(design, "Cap images at 640px, or let them fill the column?");
  assert.deepEqual(turns(), [deskTurn(message(line, line))]);
  await settled();
  assert.equal(kit.isRead(chatThreadId), false, "unread: bb's NEW divider and its push");
  const shown = await opened(line);
  assert.deepEqual(shown?.kind === "note" ? shown.news : shown, { at: kit.store.decision(d1)?.askedAt, about: { kind: "issue", issueId: design } }, "its row is the issue's, timed as it was asked");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a question's line keeps its colons as written, so bb's push reads it as the chat shows it", async () => {
  const { design, pointer, turns, message, ask } = await chatting();

  await ask(design, "Preview time: 09:00 or 17:00?");

  const line = pointer(design, "Preview time: 09:00 or 17:00?");
  assert.deepEqual(turns(), [deskTurn(message(line, line))]);
  assert.doesNotMatch(line, /\\/u, "no backslash for the push to keep");
});

test("a question's line reads as the question's words, as the issue's feed shows them: __init__ isn't bold", async () => {
  const { kit, design, pointer, turns, message, ask } = await chatting();
  const question = "Should __init__ or __new__ validate the input?";

  await ask(design, question);

  const line = pointer(design, "Should \\_\\_init\\_\\_ or \\_\\_new\\_\\_ validate the input?");
  assert.deepEqual(turns(), [deskTurn(message(line, line))]);
  assert.equal(visibleText(line), `${OPENING}${design}: ${kit.store.decision(d1)?.question}`, "the plugin's Markdown reader reads back the feed's question");
});

test("the manager's one crew_reply is still its own in the work turn that asked", async () => {
  const { kit, workThreadId, design, pointer, turns, message, ask } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await ask(design, "Cap images at 640px?");

  assert.match(textOf(await kit.call("crew_reply", { summary: "CI is green again.", now: true }, workThreadId)), /^Sent/);
  await kit.idle(workThreadId, null);
  await settled();

  const line = pointer(design, "Cap images at 640px?");
  assert.deepEqual(turns(), [deskTurn(message(line, line)), deskTurn(message("CI is green again.", "CI is green again."))]);
});

test("two questions on two issues in one work turn post two lines, in the order asked", async () => {
  const { workThreadId, kit, design, ci, pointer, turns, message, ask } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  await ask(design, "Cap images at 640px?");
  await ask(ci, "Drop Node 20 from CI?");

  const [first, second] = [pointer(design, "Cap images at 640px?"), pointer(ci, "Drop Node 20 from CI?")];
  assert.deepEqual(turns(), [deskTurn(message(first, first)), deskTurn(message(second, second))]);
});

test("the plugin's own question at an issue's third failed verification gets a line too, naming why the last round failed", async () => {
  const { kit, workThreadId, coordinatorId, pointer, turns, message } = await chatting({ verify: true });
  const { issue, agentThreadId } = await startedAgent(kit, workThreadId);
  const before = turns().length;

  await toCap(kit, workThreadId, coordinatorId, issue, agentThreadId);
  await settled();

  const line = pointer(issue, "✗ Failed verification, 0 of 1 criteria passed.");
  assert.deepEqual(turns().slice(before).filter(({ messages }) => messages.some((text) => text.startsWith(OPENING))), [deskTurn(message(line, line))]);
});

test("a cap question asked while the user's message is answered goes out as that turn closes, as a message of its own; the news before it had joined its own message", async () => {
  const { kit, workThreadId, coordinatorId, pointer, turns, message, wake, send } = await chatting({ verify: true });
  const { issue, agentThreadId } = await startedAgent(kit, workThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  const fresh = threadIn(textOf(await kit.call("agent_start", { issue }, workThreadId)));
  await settled();
  const before = turns().length;
  await wake({ summary: "Build OK." });
  await wake({ summary: "Docs OK." });
  await wake({ summary: "Tests OK." });
  await send("Check progress.");
  for (const queued of kit.queued(workThreadId)) await kit.dispatch(queued);
  await settled();

  await failsVerification(kit, coordinatorId, fresh);
  await settled();
  assert.deepEqual(kit.store.owedPointers(coordinatorId).map(({ id }) => id), [d1], "asked at the cap, while the user's message is answered");
  await kit.call("crew_reply", { summary: "I checked." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  const line = pointer(issue, "✗ Failed verification, 0 of 1 criteria passed.");
  assert.deepEqual(turns().slice(before), [
    deskTurn(message("Build OK.", "Build OK.")),
    { by: "user", user: ["Check progress."], messages: ["I checked."], end: COMPLETED },
    deskTurn(message(line, line)),
  ]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a cap question whose issue is canceled while the user's message is answered gets no line, as it no longer takes an answer", async () => {
  const { kit, workThreadId, coordinatorId, turns, send } = await chatting({ verify: true });
  const { issue, agentThreadId } = await startedAgent(kit, workThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  await failsVerification(kit, coordinatorId, agentThreadId);
  const fresh = threadIn(textOf(await kit.call("agent_start", { issue }, workThreadId)));
  await send(`Cancel ${issue}.`);
  for (const queued of kit.queued(workThreadId)) await kit.dispatch(queued);
  await settled();

  await failsVerification(kit, coordinatorId, fresh);
  assert.deepEqual(kit.store.owedPointers(coordinatorId).map(({ id }) => id), [d1], "asked at the cap, while the user's message is answered");
  await kit.call("agent_stop", { agent: "a2" }, workThreadId);
  await kit.call("issue_update", { id: issue, status: "canceled" }, workThreadId);
  await kit.call("crew_reply", { summary: `Canceled ${issue}.` }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  await kit.tick();

  assert.deepEqual(turns().at(-1), { by: "user", user: [`Cancel ${issue}.`], messages: [`Canceled ${issue}.`], end: COMPLETED });
  assert.ok(turns().every(({ messages }) => messages.every((text) => !text.startsWith(OPENING))), "no line, ever");
  assert.deepEqual([kit.store.owedPointers(coordinatorId), kit.store.managersWithNewsWaiting()], [[], []], "its pointer was taken back");
});

test("with a news message unread and nothing waiting, a question's line goes out at once as a message of its own, unread", async () => {
  const { kit, chatThreadId, design, ci, pointer, turns, message, ask, wake } = await chatting();
  await wake({ summary: `${ci}'s CI is running.`, about: ci });
  await settled();
  assert.equal(kit.isRead(chatThreadId), false, "the news is unread");

  await ask(design, "Cap images at 640px?");

  const line = pointer(design, "Cap images at 640px?");
  assert.deepEqual(turns(), [deskTurn(message(`${ci}'s CI is running.`, `${ci}'s CI is running.`)), deskTurn(message(line, line))]);
  await settled();
  assert.equal(kit.isRead(chatThreadId), false, "still unread: bb pushes it");
});

test("with news unread, a question's line goes out at once as a message of its own, led by its line; news after it joins it as a row, as it joins a now update's; the next now update starts its own", async () => {
  const { design, ci, pointer, turns, message, ask, wake, opened } = await chatting();
  const [release, running, ready] = ["0.57.0 is released.", `${ci}'s CI is running.`, `${ci} is green.`];
  await wake({ summary: release, about: "the release" });
  assert.match(await wake({ summary: running, about: ci }), /^Added/);

  await ask(design, "Cap images at 640px?");
  assert.match(await wake({ summary: ready, about: ci }), /^Added/);
  await wake({ summary: `${design} is capped at 640px.`, about: design, now: true });

  const line = pointer(design, "Cap images at 640px?");
  assert.deepEqual(turns(), [deskTurn(message(release, release)), deskTurn(message(line, line)), deskTurn(message(`${design} is capped at 640px.`, `${design} is capped at 640px.`))]);
  const rows = await opened(line);
  assert.deepEqual(
    rows?.kind === "batch" ? rows.rows.map(({ latest }) => latest.summary) : rows,
    [line, ready],
    "the pointer's row first, then the news that joined it",
  );
});

test("a question on an issue, then an update on that issue while the chat is unread: one message, one row for the issue, led by the question, the update under its Earlier; crew_reply's unread list has one line for the issue", async () => {
  const { design, pointer, turns, message, ask, wake, opened } = await chatting();
  const atWork = `${design}'s agent is at work.`;
  await ask(design, "Cap images at 640px?");

  const said = await wake({ summary: atWork, about: design });

  const line = pointer(design, "Cap images at 640px?");
  assert.match(said, /^Added/);
  assert.deepEqual(turns(), [deskTurn(message(line, line))], "the update joined the question's message, which its line still leads");
  const rows = await opened(line);
  assert.deepEqual(rows?.kind === "batch" ? rows.rows.map(({ latest, earlier }) => [latest.summary, earlier.map(({ summary }) => summary)]) : rows, [[line, [atWork]]]);
  const unread = said.split("don't say them again:\n")[1]?.split("\n").map((entry) => entry.replace(/\d{4}-\d\d-\d\dT\d\d:\d\dZ/u, "<time>"));
  assert.deepEqual(unread, [`- ${design}, <time>, sent, now: ${visibleText(line)}`, `  - earlier, <time>: ${atWork}`]);
});

test("two questions' lines and a now note waiting on the user's message each go out alone as that turn closes, after the answer, which carries the plain news", async () => {
  const { kit, workThreadId, design, ci, pointer, turns, message, send } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await send("Status?");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-9 failed twice.", now: true }, workThreadId)), /^Kept, not sent yet/);
  await kit.idle(workThreadId, null);
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "Build passed." }, workThreadId)), /^Kept, not sent yet/);
  await kit.idle(workThreadId, null);
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("the message waits behind the wakes"));
  await settled();
  kit.clock.now += MINUTE;
  for (const issue of [design, ci]) await kit.call("crew_ask_user", { question: `Ship ${issue} today?`, options: ["Yes", "No"], issue }, workThreadId);
  await settled();
  await kit.call("crew_reply", { summary: "All green but BBP-9." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  const [first, second] = [pointer(design, `Ship ${design} today?`), pointer(ci, `Ship ${ci} today?`)];
  assert.deepEqual(turns(), [
    { by: "user", user: ["Status?"], messages: [message("All green but BBP-9.", "All green but BBP-9.", "Build passed.")], end: COMPLETED },
    deskTurn(message("BBP-9 failed twice.", "BBP-9 failed twice.")),
    deskTurn(message(first, first)),
    deskTurn(message(second, second)),
  ]);
});

test("while the user's message is answered, a question's line waits, then goes out as that turn closes, after the answer, as its own message", async () => {
  const { kit, workThreadId, design, pointer, turns, message, send } = await chatting();
  await send("How should images look?");

  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await settled();
  assert.deepEqual(turns(), [{ by: "user", user: ["How should images look?"], messages: [], end: null }], "nothing under the user's turn yet");

  await kit.call("crew_reply", { summary: `I asked on ${design}.` }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  const line = pointer(design, "Cap images at 640px?");
  assert.deepEqual(turns(), [{ by: "user", user: ["How should images look?"], messages: [`I asked on ${design}.`], end: COMPLETED }, deskTurn(message(line, line))]);
});

test("with a question's line waiting on the user's message, a wake's news waits too and rides under the answer; the line goes out alone as that turn closes", async () => {
  const { kit, workThreadId, design, pointer, turns, message, send } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await send("Status?");
  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await settled();

  assert.match(textOf(await kit.call("crew_reply", { summary: "Build passed." }, workThreadId)), /^Kept, not sent yet/);
  await kit.idle(workThreadId, null);
  await kit.dispatch(kit.queued(workThreadId)[0] ?? assert.fail("the message waits behind the wake"));
  await settled();
  await kit.call("crew_reply", { summary: "All green." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  const line = pointer(design, "Cap images at 640px?");
  assert.deepEqual(turns(), [{ by: "user", user: ["Status?"], messages: [message("All green.", "All green.", "Build passed.")], end: COMPLETED }, deskTurn(message(line, line))]);
});

test("a question withdrawn while its line waits on the user's turn posts nothing, ever", async () => {
  const { kit, workThreadId, turns, design, send } = await chatting();
  await send("How should images look?");
  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await kit.call("crew_withdraw_question", { decision: "d1", reason: "You answered in the chat." }, workThreadId);
  await kit.call("crew_reply", { summary: "Capped at 640px, as you said." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  await kit.tick();

  assert.deepEqual(turns(), [{ by: "user", user: ["How should images look?"], messages: ["Capped at 640px, as you said."], end: COMPLETED }]);
  assert.deepEqual(kit.store.managersWithNewsWaiting(), []);
});

test("a question answered on the board before its line goes out posts nothing", async () => {
  const { kit, coordinatorId, workThreadId, design, turns, send } = await chatting();
  await send("How should images look?");
  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await kit.rpc.answerDecision({ coordinatorId, decisionId: d1, answer: "Yes" });
  await kit.call("crew_reply", { summary: "Noted." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(turns(), [{ by: "user", user: ["How should images look?"], messages: ["Noted."], end: COMPLETED }]);
});

test("a question's line goes into the open turn a question card holds, above the card", async () => {
  const { kit, workThreadId, design, pointer, turns, message } = await chatting();
  await kit.call("crew_ask_user", { question: "Digest at 9 or 5?", options: ["9", "5"] }, workThreadId);
  await settled();

  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await settled();

  const line = pointer(design, "Cap images at 640px?");
  assert.deepEqual(turns(), [{ by: "desk", user: [], messages: [message(line, line)], end: null }], "the card still holds the turn");
});

test("a manager with no chat gets nothing new anywhere: no line, no note, and crew_ask_user's answer is as before", async () => {
  const { kit, threadId } = await coordinating({ verify: false });
  const issue = issueIn(textOf(await kit.call("issue_create", ISSUE, threadId)));

  const said = textOf(await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue }, threadId));
  await settled();
  await kit.tick();

  assert.equal(said, `Asked the user d1 in ${issue}'s feed; ${issue} waits under Needs you on their board until they answer. Carry on with other work, or end your turn: their answer wakes you, and crew_catch_up returns it.`);
  assert.deepEqual(kit.store.managersWithNewsWaiting(), []);
  assert.deepEqual(kit.desks.problems(), []);
});

test("a long question's line is cut to its first sentence, then to the push's 180 characters as shown, so the push carries it whole", async () => {
  const { design, turns, ask } = await chatting();

  await ask(design, `${"Should every image on the board be capped ".repeat(8)}at 640px? It decides the layout.`);

  const [line] = turns()[0]?.messages[0]?.split("\n\n") ?? [];
  const shown = (line ?? "").replace(/\[([^\]]+)\]\([^)]+\)/u, "$1");
  assert.equal(shown.length, 180);
  assert.match(shown, /…$/u);
});
