import assert from "node:assert/strict";
import { test } from "node:test";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { issueLinkMarkdown } from "../../../model/issue/link/issue-link.ts";
import { memoryStorage } from "../../memory-storage.ts";
import { decisionIdSchema } from "../../../model/decision.ts";
import { issueIdSchema } from "../../../model/issue/issue.ts";
import { coordinating, ISSUE, issueIn, settled, startedAgent, textOf, toCap } from "../../test-harness.ts";

// A question the user is asked on one of a chat manager's issues gets one line in the chat, the
// plugin's, pointing to it: a now note about the issue. It goes out at once as a message of its own
// (unread, so bb pushes it), even while news is unread, carrying the waiting news under it; while the
// user's own message is being answered, it goes out as that turn closes, after the answer. A
// question answered or withdrawn before then gets none. Driven through the relay as bb drives it.

const MINUTE = 60_000;
const OPENING = "I have a question for you on ";
/** The plugin's id, as the harness loads it: an issue's link names it. */
const PLUGIN_ID = "regional-manager";

/** A started manager with its chat on, which the user read and left, and two issues on its board. */
async function chatting(options: { verify?: boolean } = {}) {
  const storage = memoryStorage();
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: options.verify ?? false, storage: storage.storage });
  const chatThreadId = await kit.chatOn(coordinatorId);
  await kit.readChat(chatThreadId);
  const filed = async (title: string) => issueIn(textOf(await kit.call("issue_create", { ...ISSUE, title }, workThreadId)));
  const [design, ci] = [await filed("Image width"), await filed("CI")];
  const link = (issueId: string) => issueLinkMarkdown(PLUGIN_ID, { coordinatorId, issueId: issueIdSchema.parse(issueId) });
  /** The chat's turns after its first, which only says it opened: who opened each, its messages' first paragraphs, and whether it ended. */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ by, messages, end }) => ({ by, messages: messages.map(({ text }) => text.split("\n\n")[0] ?? ""), ended: end !== null }));
  /** crew_ask_user on `issue` from the work thread; what it answered. */
  const ask = async (issue: string, question: string) => {
    kit.clock.now += MINUTE;
    const result = textOf(await kit.call("crew_ask_user", { question, options: ["Cap", "Fill"], issue }, workThreadId));
    await settled();
    return result;
  };
  /** A wake whose turn writes `note` with crew_reply, then ends. */
  const wake = async (note: { summary: string; about?: string; now?: boolean; unreadSummary?: string }) => {
    kit.clock.now += MINUTE;
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    const said = textOf(await kit.call("crew_reply", note, workThreadId));
    await kit.idle(workThreadId, null);
    await settled();
    return said;
  };
  /** What the directive draws for the chat's last message. */
  const opened = async () => (await kit.rpc.chatNotes({ ids: idsIn(kit.desks.turns(chatThreadId).at(-1)?.messages.at(-1)?.text ?? "") }))?.message;
  return { kit, db: storage.db, coordinatorId, workThreadId, chatThreadId, design, ci, link, turns, ask, wake, opened };
}

const idsIn = (message: string): NoteId[] => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(message)?.[1]);

test("a question on an issue, with the user elsewhere, posts exactly one line in a turn of its own: the issue's link and the question's first sentence; the chat reads unread, so bb pushes it", async () => {
  const { kit, chatThreadId, design, link, turns, ask, opened } = await chatting();

  const said = await ask(design, "Cap images at 640px, or let them fill the column? Both keep the board readable.");

  assert.match(said, /The plugin posts one line in your chat pointing the user to it, so don't repeat it in crew_reply\./);
  assert.deepEqual(turns(), [{ by: "desk", messages: [`${OPENING}${link(design)}: Cap images at 640px, or let them fill the column?`], ended: true }]);
  await settled();
  assert.equal(kit.isRead(chatThreadId), false, "unread: bb's NEW divider and its push");
  const shown = await opened();
  assert.deepEqual(shown?.kind === "note" ? shown.news : null, { at: kit.store.decision(decisionIdSchema.parse("d1"))?.askedAt, about: { kind: "issue", issueId: design } }, "its row is the issue's, timed as it was asked");
  assert.deepEqual(kit.desks.problems(), []);
});

test("the manager's one crew_reply is still its own in the work turn that asked", async () => {
  const { kit, workThreadId, design, link, turns, ask } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  await ask(design, "Cap images at 640px?");

  assert.match(textOf(await kit.call("crew_reply", { summary: "CI is green again.", now: true }, workThreadId)), /^Sent/);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(turns().map(({ messages }) => messages), [[`${OPENING}${link(design)}: Cap images at 640px?`], ["CI is green again."]]);
});

test("two questions on two issues in one work turn post two lines, in the order asked", async () => {
  const { workThreadId, kit, design, ci, link, turns, ask } = await chatting();
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");

  await ask(design, "Cap images at 640px?");
  await ask(ci, "Drop Node 20 from CI?");

  assert.deepEqual(
    turns().map(({ messages }) => messages),
    [[`${OPENING}${link(design)}: Cap images at 640px?`], [`${OPENING}${link(ci)}: Drop Node 20 from CI?`]],
  );
});

test("the plugin's own question at an issue's third failed verification gets a line too, naming why the last round failed", async () => {
  const { kit, workThreadId, coordinatorId, link, turns } = await chatting({ verify: true });
  const { issue, agentThreadId } = await startedAgent(kit, workThreadId);
  const before = turns().length;

  await toCap(kit, workThreadId, coordinatorId, issue, agentThreadId);
  await settled();

  const lines = turns().slice(before).flatMap(({ messages }) => messages).filter((text) => text.startsWith(OPENING));
  assert.deepEqual(lines, [`${OPENING}${link(issue)}: ✗ Failed verification, 0 of 1 criteria passed.`]);
});

test("with a news message unread and nothing waiting, a question's line goes out at once as a message of its own, unread", async () => {
  const { kit, chatThreadId, design, ci, link, turns, ask, wake } = await chatting();
  await wake({ summary: `${ci}'s CI is running.`, about: ci });
  await settled();
  assert.equal(kit.isRead(chatThreadId), false, "the news is unread");

  await ask(design, "Cap images at 640px?");

  assert.deepEqual(
    turns().map(({ messages, ended }) => [messages, ended]),
    [
      [[`${ci}'s CI is running.`], true],
      [[`${OPENING}${link(design)}: Cap images at 640px?`], true],
    ],
  );
});

test("with two news notes waiting, the line leads one message, its row first, then a row per subject; a later update about the same issue arrives as a new message and changes nothing sent", async () => {
  const { kit, design, ci, link, turns, ask, wake, opened } = await chatting();
  await wake({ summary: "0.57.0 is released.", about: "the release" });
  await wake({ summary: `${ci}'s CI is running.`, about: ci, unreadSummary: `${ci}'s CI is running.` });
  await wake({ summary: `${design}'s agent is at work.`, about: design, unreadSummary: `${ci}'s CI is running; ${design}'s agent is at work.` });
  assert.equal(turns().length, 1, "two notes wait");

  await ask(design, "Cap images at 640px?");

  const pointer = `${OPENING}${link(design)}: Cap images at 640px?`;
  assert.deepEqual(turns().map(({ messages }) => messages), [["0.57.0 is released."], [pointer]], "led by the pointer's own line, not the manager's");
  const shown = await opened();
  assert.deepEqual(
    shown?.kind === "batch" ? shown.rows.map(({ about, latest }) => [about, latest.summary]) : shown,
    [
      [{ kind: "issue", issueId: design }, pointer],
      [{ kind: "issue", issueId: design }, `${design}'s agent is at work.`],
      [{ kind: "issue", issueId: ci }, `${ci}'s CI is running.`],
    ],
  );

  await wake({ summary: `${design} is capped at 640px.`, about: design, now: true });
  assert.deepEqual(turns().map(({ messages }) => messages), [["0.57.0 is released."], [pointer], [`${design} is capped at 640px.`]]);
});

test("while the user's message is answered, a question's line waits, then goes out as that turn closes, after the answer, as its own message", async () => {
  const { kit, workThreadId, chatThreadId, design, link, turns } = await chatting();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "How should images look?", mentions: [] }]);
  await settled();

  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await settled();
  assert.deepEqual(turns().map(({ by, messages }) => [by, messages]), [["user", []]], "nothing under the user's turn yet");

  await kit.call("crew_reply", { summary: `I asked on ${design}.` }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(
    turns().map(({ by, messages, ended }) => [by, messages, ended]),
    [
      ["user", [`I asked on ${design}.`], true],
      ["desk", [`${OPENING}${link(design)}: Cap images at 640px?`], true],
    ],
  );
});

test("a question withdrawn while its line waits on the user's turn posts nothing, ever", async () => {
  const { kit, workThreadId, chatThreadId, design, turns } = await chatting();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "How should images look?", mentions: [] }]);
  await settled();
  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await kit.call("crew_withdraw_question", { decision: "d1", reason: "You answered in the chat." }, workThreadId);
  await kit.call("crew_reply", { summary: "Capped at 640px, as you said." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  await kit.tick();

  assert.deepEqual(turns().map(({ messages }) => messages), [["Capped at 640px, as you said."]]);
  assert.deepEqual(kit.store.managersWithNewsWaiting(), []);
});

test("a question answered on the board before its line goes out posts nothing", async () => {
  const { kit, coordinatorId, workThreadId, chatThreadId, design, turns } = await chatting();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "How should images look?", mentions: [] }]);
  await settled();
  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await kit.rpc.answerDecision({ coordinatorId, decisionId: decisionIdSchema.parse("d1"), answer: "Yes" });
  await kit.call("crew_reply", { summary: "Noted." }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(turns().map(({ messages }) => messages), [["Noted."]]);
});

test("a question's line goes into the open turn a question card holds, above the card", async () => {
  const { kit, workThreadId, chatThreadId, design, link } = await chatting();
  await kit.call("crew_ask_user", { question: "Digest at 9 or 5?", options: ["9", "5"] }, workThreadId);
  await settled();

  await kit.call("crew_ask_user", { question: "Cap images at 640px?", options: ["Yes", "No"], issue: design }, workThreadId);
  await settled();

  const [card] = kit.desks.turns(chatThreadId).slice(1);
  assert.deepEqual(
    card?.messages.map(({ text }) => text.split("\n\n")[0]),
    [`${OPENING}${link(design)}: Cap images at 640px?`],
  );
  assert.equal(card?.end, null, "the card still holds the turn");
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

test("a long question's line is cut to its first sentence, then to the summary's 180 characters as shown", async () => {
  const { design, turns, ask } = await chatting();

  await ask(design, `${"Should every image on the board be capped ".repeat(8)}at 640px? It decides the layout.`);

  const [line] = turns()[0]?.messages ?? [];
  const shown = (line ?? "").replace(/\[([^\]]+)\]\([^)]+\)/u, "$1");
  assert.equal(shown.length, 180);
  assert.match(shown, /…$/u);
});
