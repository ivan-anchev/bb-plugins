import assert from "node:assert/strict";
import { test } from "node:test";
import { isRefusal, ISSUE, settled, textOf } from "../../testing/helpers.ts";
import { QUESTION, CONTEXT, d1, chatting, idsShown, open, leads } from "../../testing/chat/questions.ts";

// In a chat, a question's context is its one line above the card, held to crew_reply's summary
// rule, and details fold under it. A question on an issue, or from a manager with no chat, is as before.

test("a 400-character context is refused, naming the count and details, and nothing is asked; the same question with a short context and details shows one line, a Details row, then the card", async () => {
  const { kit, coordinatorId, ask, turns, cards, opened } = await chatting();
  const long = `You asked for a daily digest of the crew's work. ${"It lists every handoff, verdict and merge since the last one, and what waits on you. ".repeat(5)}`.slice(0, 400);

  const refused = await ask({ context: long, options: ["09:00", "17:00"] });
  assert.ok(isRefusal(refused));
  assert.equal(textOf(refused), "crew_ask_user is refused and nothing was asked:\ncontext shows 400 characters; the chat shows at most 300. Lead with why you ask: a push and the sidebar show only the first 180 characters. Move the rest into details.");
  assert.deepEqual([kit.store.decisions(coordinatorId), turns(), cards()], [[], [], []], "no question, no message, no card");

  const details = "## What it lists\n\nEvery handoff, verdict and merge since the last one.";
  assert.match(textOf(await ask({ context: CONTEXT, details, options: ["09:00", "17:00"] })), /^Asked the user d1 in their chat/, "the refusal's advice works in the same turn");
  const [id] = await idsShown(turns);
  assert.deepEqual(turns(), [open([`${CONTEXT}\n\n::rm-notes{ids="${id}"}`])]);
  assert.deepEqual(await opened(), [{ id, visual: null, details }]);
  assert.deepEqual(cards().map(({ status, question }) => [status, question]), [["pending", QUESTION]]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("in a chat, a context of 301 characters as shown is refused, naming the limit and what leads; one of 300 is asked and shows whole above the card", async () => {
  const { ask, turns } = await chatting();

  const refused = await ask({ context: "c".repeat(301), options: ["09:00", "17:00"] });
  assert.ok(isRefusal(refused));
  assert.match(textOf(refused), /^crew_ask_user is refused and nothing was asked:\ncontext shows 301 characters; the chat shows at most 300\. Lead with why you ask: a push and the sidebar show only the first 180 characters\./);

  assert.match(textOf(await ask({ context: "c".repeat(300), options: ["09:00", "17:00"] })), /^Asked the user d1 in their chat/);
  assert.deepEqual(turns(), [open(["c".repeat(300)])]);
});

test("a context of one short sentence and nothing to fold is the whole message, with no Details row", async () => {
  const { ask, turns } = await chatting();
  await ask({ context: CONTEXT, options: ["09:00", "17:00"] });
  assert.deepEqual(turns(), [open([CONTEXT])]);
});

test("in a chat, a context of a list, or details or an option's details with no context to fold under, is refused, saying what to write", async () => {
  const { kit, coordinatorId, ask } = await chatting();
  const list = await ask({ context: "- the digest\n- its time", options: ["09:00", "17:00"] });
  assert.equal(textOf(list), "crew_ask_user is refused and nothing was asked:\ncontext is one paragraph of plain words, links, bold and code. Lists, headings, tables, diagrams, pictures and pages go in details.");
  for (const args of [{ details: "Why.", options: ["09:00", "17:00"] }, { options: [{ label: "09:00", details: "Before standup." }, "17:00"] }]) {
    assert.equal(textOf(await ask(args)), "crew_ask_user is refused and nothing was asked: in your chat, details and each option's details fold under context, the one line the user reads above the card. Write context.");
  }
  assert.deepEqual(kit.store.decisions(coordinatorId), []);
});

test("a question on an issue keeps a long context whole in its feed, as before, and only its first line points to it in the chat; details there are refused, saying to put them in context", async () => {
  const { kit, coordinatorId, workThreadId, turns } = await chatting();
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, workThreadId);
  const long = "x".repeat(400);

  const onIssue = await kit.call("crew_ask_user", { question: QUESTION, context: long, options: ["09:00", "17:00"], issue: "WEB-1" }, workThreadId);
  assert.match(textOf(onIssue), /^Asked the user d1 in WEB-1's feed/);
  assert.equal(kit.store.decision(d1)?.context, long);

  const withDetails = await kit.call("crew_ask_user", { question: QUESTION, context: "Short.", details: "More.", issue: "WEB-1" }, workThreadId);
  assert.equal(textOf(withDetails), "crew_ask_user is refused and nothing was asked: details fold under context only in your chat, for a question on no issue. On an issue, put them in context, which its feed shows whole.");
  assert.equal(kit.store.decisions(coordinatorId).length, 1);
  await settled();
  assert.deepEqual(
    leads(turns()).map(({ messages }) => messages.map((text) => text.replace(/\(.*?\)/u, "(…)"))),
    [[`I have a question for you on [WEB-1](…): ${QUESTION}`]],
    "the pointer, never the context",
  );
});

test("a question asked before the chat held its context to one line comes back after a reload as that context's first sentence, the whole context and options' details under Details", async () => {
  const { kit, coordinatorId, chatThreadId, turns, opened } = await chatting();
  const context = `You asked for a daily digest. ${"It lists every handoff, verdict and merge. ".repeat(8)}`.trim();
  kit.store.insertDecision(coordinatorId, { question: QUESTION, context, details: null, options: [{ label: "09:00", details: "Before standup." }, { label: "17:00", details: null }], recommended: null, issueId: null }, [], 2_000);

  await kit.desks.recover(chatThreadId);
  await settled();

  const [id] = await idsShown(turns);
  assert.equal(turns().at(-1)?.messages.at(-1), `You asked for a daily digest.\n\n::rm-notes{ids="${id}"}`);
  assert.deepEqual(await opened(), [{ id, visual: null, details: `${context}\n\n**09:00**\n\nBefore standup.` }]);
});

test("in a chat, a context with a hard line break is refused, saying to join the lines; one of 4,100 characters is refused with the chat's rule and details, not the issue feed's 4,000", async () => {
  const { kit, coordinatorId, ask } = await chatting();

  assert.equal(textOf(await ask({ context: "Build passed.  \nDeploy pending.", options: ["09:00", "17:00"] })), "crew_ask_user is refused and nothing was asked:\ncontext breaks its line, and the chat shows it as one line. Join the lines, or move the rest into details.");
  assert.equal(textOf(await ask({ context: "x".repeat(4_100), options: ["09:00", "17:00"] })), "crew_ask_user is refused and nothing was asked:\ncontext runs 4,100 characters as written; it takes at most 2,000, links' addresses included, and the chat shows at most 300. Lead with why you ask: a push and the sidebar show only the first 180 characters. Move the rest into details.");
  assert.deepEqual(kit.store.decisions(coordinatorId), []);
});

test("an accepted two-sentence context shows whole above the card, however long its details and options' details run together", async () => {
  const { ask, turns, opened } = await chatting();
  const context = "The tests passed. Sign-off is due today.";
  const details = "d".repeat(19_990);

  assert.match(textOf(await ask({ context, details, options: [{ label: "Canary", details: "Deploy to canary." }, "Wait"] })), /^Asked the user d1/);

  const [id] = await idsShown(turns);
  assert.deepEqual(turns(), [open([`${context}\n\n::rm-notes{ids="${id}"}`])]);
  assert.deepEqual(await opened(), [{ id, visual: null, details: `${details}\n\n**Canary**\n\nDeploy to canary.` }]);
});
