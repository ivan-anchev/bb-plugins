import assert from "node:assert/strict";
import { test } from "node:test";
import type { Nodes } from "mdast";
import { idsOfDirective } from "../../../model/chat/note.ts";
import { decisionIdSchema } from "../../../model/decision.ts";
import { parsedMarkdown } from "../../../model/markdown.ts";
import { doorbellOf, isRefusal, ISSUE, settled, textOf } from "../../testing/helpers.ts";
import { asShown } from "../../testing/fake-bb/desk.ts";
import { QUESTION, CONTEXT, d1, chatting, idsShown, open, leads, ended } from "../../testing/chat/questions.ts";

// A question on no issue, asked by a manager with a chat: the card bb shows there, its answer, and
// what becomes of it as the user stops it, the manager settles it elsewhere, or the plugin reloads.
// bb's side is the fake desk, as strict as bb 0.52 measured live (testing/fake-bb/desk.ts).

const d2 = decisionIdSchema.parse("d2");

test("crew_ask_user with no issue returns at once; the chat shows the context's line with each option's details under its Details row, then bb's card holding its turn; the question waits under Needs you", async () => {
  const { kit, coordinatorId, ask, turns, cards, outcome, opened } = await chatting();

  const asked = await ask({ context: CONTEXT, options: [{ label: "09:00", details: "Before **standup**." }, "17:00"], recommended: "09:00" });

  assert.match(textOf(asked), /^Asked the user d1 in their chat, as a question card after any you asked before; it also waits under Needs you on their board until they answer\./);
  const [id] = await idsShown(turns);
  assert.deepEqual(turns(), [open([`${CONTEXT}\n\n::rm-notes{ids="${id}"}`])], "one message, the context's line and its Details row, then the card, in a turn the card holds open");
  assert.deepEqual(await opened(), [{ id, visual: null, details: "**09:00** (recommended)\n\nBefore **standup**." }]);
  assert.deepEqual(cards(), [{ status: "pending", question: QUESTION, options: [["09:00", "Recommended"], ["17:00", null]] }]);
  assert.equal(outcome(), null);
  assert.deepEqual(
    (await kit.rpc.board({ coordinatorId })).decisions.map(({ id, issueId }) => [id, issueId]),
    [[d1, null]],
    "under Needs you, on no issue",
  );
  assert.deepEqual(kit.desks.problems(), []);
});

test("an option picked on the card is stored as the decision's outcome, ends its turn as bb's Answered row, and wakes the manager", async () => {
  const { kit, workThreadId, chatThreadId, ask, turns, cards, outcome } = await chatting();
  await ask({ options: ["09:00", "17:00"] });
  const rung = kit.doorbellsSent(workThreadId).length;

  kit.desks.answerCard(chatThreadId, { option: "17:00" });
  await settled();

  assert.deepEqual(outcome(), { kind: "answered", text: "17:00", source: { kind: "feed" }, at: outcome()?.at });
  assert.deepEqual(cards(), [{ status: "resolved", question: QUESTION, options: [["09:00", null], ["17:00", null]] }]);
  assert.deepEqual(turns(), [ended([])]);
  assert.deepEqual(kit.doorbellsSent(workThreadId).slice(rung), [doorbellOf(`The user answered your question d1: ${QUESTION}`)]);
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer typed on the card is stored in the user's words, trimmed, and wakes the manager", async () => {
  const { kit, workThreadId, chatThreadId, ask, turns, outcome } = await chatting();
  await ask({});
  const rung = kit.doorbellsSent(workThreadId).length;

  kit.desks.answerCard(chatThreadId, { words: "  Weekly, on Mondays  " });
  await settled();

  const stored = outcome();
  assert.equal(stored?.kind === "answered" ? stored.text : null, "Weekly, on Mondays");
  assert.deepEqual(turns(), [ended([])]);
  assert.equal(kit.doorbellsSent(workThreadId).length, rung + 1);
});

test("a question on an issue goes into its feed, shows no card, and the chat gets one line pointing to it", async () => {
  const { kit, workThreadId, ask, turns, cards } = await chatting();
  await kit.call("issue_create", { ...ISSUE, status: "backlog" }, workThreadId);

  assert.match(textOf(await ask({ options: ["09:00", "17:00"], issue: "WEB-1" })), /^Asked the user d1 in WEB-1's feed/);
  assert.deepEqual(
    leads(turns()).map(({ messages }) => messages.map((text) => text.replace(/\(.*?\)/u, "(…)"))),
    [["I have a question for you on [WEB-1](…): Digest at 09:00 or 17:00?"]],
  );
  assert.deepEqual(cards(), []);
});

test("a question bb's card can't show, five options, is refused before bb sees it, saying why, and nothing is asked", async () => {
  const { kit, coordinatorId, ask, turns, cards } = await chatting();

  const refused = await ask({ options: ["a", "b", "c", "d", "e"] });

  assert.ok(isRefusal(refused));
  assert.equal(textOf(refused), "crew_ask_user is refused and nothing was asked: the question card in the user's chat can't show it.\n- User questions cannot include more than 4 options");
  assert.deepEqual([kit.store.decisions(coordinatorId), turns(), cards()], [[], [], []]);
});

test("a wake while the manager's card waits runs at once, and its news goes out above the card at once; the next wake's news goes out alone after it, in the same turn", async () => {
  const { kit, workThreadId, chatThreadId, ask, turns, cards } = await chatting();
  await ask({ options: ["09:00", "17:00"] });

  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.equal(kit.thread(workThreadId).status, "active", "the wake runs");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-4 merged." }, workThreadId)), /^Sent/);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(leads(turns()), [open(["BBP-4 merged."])], "the news doesn't wait for the card");
  await kit.woken(workThreadId, "[Regional Manager] 1 update.");
  assert.match(textOf(await kit.call("crew_reply", { summary: "BBP-5's CI failed twice." }, workThreadId)), /^Sent/);
  await kit.idle(workThreadId, null);
  await settled();

  assert.deepEqual(leads(turns()), [open(["BBP-4 merged.", "BBP-5's CI failed twice."])], "each a message in the turn the card holds open");
  assert.equal(idsOfDirective(/ids="([^"]+)"/.exec(turns()[0]?.messages[1] ?? "")?.[1]).length, 1, "the second note alone");
  assert.equal(cards()[0]?.status, "pending");
  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();
  assert.deepEqual(leads(turns()), [ended(["BBP-4 merged.", "BBP-5's CI failed twice."])], "nothing waits as the card's turn closes");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a card asked in the work turn reading the user's message keeps the chat's turn open past that turn's end, and closes it once answered", async () => {
  const { kit, workThreadId, chatThreadId, cards } = await chatting();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Set up a digest", mentions: [] }]);
  await settled();

  await kit.call("crew_ask_user", { question: QUESTION, options: ["09:00", "17:00"] }, workThreadId);
  await kit.call("crew_end_turn", { reason: "Asked the user when" }, workThreadId);
  await kit.idle(workThreadId, null);
  await settled();
  assert.deepEqual(kit.desks.turns(chatThreadId).at(-1)?.end, null, "still open: the card holds it");
  assert.equal(cards()[0]?.status, "pending");

  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();
  assert.deepEqual(kit.desks.turns(chatThreadId).at(-1)?.end, { status: "completed", error: null });
  assert.deepEqual(kit.desks.problems(), []);
});

test("a question answered in words or withdrawn closes its card, saying how, and its turn; the next card shows", async () => {
  const { kit, workThreadId, ask, turns, cards, outcome } = await chatting();
  await ask({ options: ["09:00", "17:00"] });
  await ask({ question: "Include closed issues?", options: ["Yes", "No"] });
  assert.deepEqual(cards().map(({ status }) => status), ["pending"], "one card at a time");

  await kit.call("crew_record_answer", { decision: d1, answer: "09:00", source: "chat" }, workThreadId);
  await settled();
  assert.deepEqual(outcome()?.kind, "answered");
  assert.deepEqual(
    kit.thread(kit.store.chat(kit.store.coordinators()[0]?.id ?? assert.fail("no manager"))?.threadId ?? "").asks.map(({ status }) => status),
    ["resolved", "pending"],
    "the first closed, the second shown",
  );

  await kit.call("crew_withdraw_question", { decision: d2, reason: "Superseded by the digest's settings" }, workThreadId);
  await settled();
  assert.deepEqual(cards().map(({ status }) => status), ["resolved", "resolved"]);
  assert.deepEqual(turns(), [ended([]), ended([])]);
  assert.deepEqual(
    kit.askAnswers.answered.map(({ freeText }) => freeText),
    ["Answered elsewhere: 09:00", "Withdrawn by your manager: Superseded by the digest's settings"],
    "each card's row says how it was settled",
  );
  assert.deepEqual(kit.desks.problems(), []);
});

test("an answer to a card whose question was withdrawn meanwhile isn't stored, and the chat says so", async () => {
  const { kit, workThreadId, chatThreadId, ask, turns, outcome } = await chatting();
  await ask({ options: ["09:00", "17:00"] });
  // why: bb refuses the plugin's close, so the user answers the card after the withdrawal.
  kit.askAnswers.refusal = new Error("HTTP 503");
  await kit.call("crew_withdraw_question", { decision: d1, reason: "Moot now" }, workThreadId);
  await settled();
  const rung = kit.doorbellsSent(workThreadId).length;

  kit.desks.answerCard(chatThreadId, { option: "17:00" });
  await settled();

  assert.deepEqual(outcome(), { kind: "withdrawn", reason: "Moot now", at: outcome()?.at });
  assert.deepEqual(turns(), [ended([]), ended([`Your answer to "${QUESTION}" wasn't stored, as your manager withdrew it: Moot now.`])], "the card's turn ends as bb's Answered row, then a turn of its own says so");
  assert.equal(kit.doorbellsSent(workThreadId).length, rung, "nothing wakes the manager");
});

test("Stop, or the card's Cancel, sets the card aside: the composer is back, the question stays under Needs you, and its row shows the card again", async () => {
  const { kit, coordinatorId, chatThreadId, ask, turns, cards, outcome } = await chatting();
  await ask({ context: CONTEXT, options: ["09:00", "17:00"] });

  await kit.desks.cancelCard(chatThreadId);
  await settled();
  assert.deepEqual(cards().map(({ status }) => status), ["interrupted"]);
  assert.deepEqual(turns(), [ended([CONTEXT], "interrupted")]);
  assert.equal(outcome(), null, "still open");

  await kit.rpc.showQuestion({ coordinatorId, decisionId: d1 });
  await kit.rpc.showQuestion({ coordinatorId, decisionId: d1 });
  await settled();
  assert.deepEqual(cards().map(({ status }) => status), ["interrupted", "pending"], "shown again, once");
  assert.deepEqual(turns().at(-1), open([CONTEXT]));

  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();
  assert.equal(outcome()?.kind, "answered");
  assert.deepEqual(kit.desks.problems(), []);
});

test("after a reload every open question on no issue is shown again, oldest first, one card at a time", async () => {
  const { kit, chatThreadId, ask, cards } = await chatting();
  await ask({ options: ["09:00", "17:00"] });
  await ask({ question: "Include closed issues?", options: ["Yes", "No"] });

  await kit.desks.recover(chatThreadId);
  await settled();
  assert.deepEqual(
    cards().map(({ status, question }) => [status, question]),
    [
      ["interrupted", QUESTION],
      ["pending", QUESTION],
    ],
  );

  kit.desks.answerCard(chatThreadId, { option: "17:00" });
  await settled();
  assert.deepEqual(cards().at(-1), { status: "pending", question: "Include closed issues?", options: [["Yes", null], ["No", null]] });
  assert.deepEqual(kit.desks.problems(), []);
});

test("Stop with another question waiting gives the composer back, showing no card; the next ask shows the oldest still waiting first", async () => {
  const { kit, chatThreadId, ask, cards } = await chatting();
  await ask({ options: ["09:00", "17:00"] });
  await ask({ question: "Include closed issues?", options: ["Yes", "No"] });

  await kit.desks.stop(chatThreadId);
  await settled();
  assert.deepEqual(cards().map(({ status }) => status), ["interrupted"], "no card waits: the composer is back");

  await ask({ question: "Send it by mail too?", options: ["Yes", "No"] });
  assert.deepEqual(
    cards().map(({ status, question }) => [status, question]),
    [
      ["interrupted", QUESTION],
      ["pending", "Include closed issues?"],
    ],
  );
  kit.desks.answerCard(chatThreadId, { option: "No" });
  await settled();
  assert.deepEqual(cards().at(-1)?.question, "Send it by mail too?");
  assert.deepEqual(kit.desks.problems(), []);
});

test("context and four options with details post exactly one message before one card, and two options defining the same [plan] each link to their own page", async () => {
  const { ask, turns, cards, opened } = await chatting();
  const pricing = (vendor: string) => `See [Pricing][plan].\n\n[plan]: https://${vendor}.example/pricing`;

  await ask({
    context: "Pick the vendor for the digest's mail. Compare [their terms][terms].\n\n[terms]: https://compare.example/terms",
    options: ["alpha", "beta", "gamma", "delta"].map((vendor) => ({ label: vendor, details: pricing(vendor) })),
  });

  const shown = turns();
  assert.equal(shown.length, 1);
  assert.equal(shown[0]?.messages.length, 1, "one message before the card");
  assert.deepEqual(cards().map(({ status }) => status), ["pending"], "one card");
  const links: [string, string][] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "link") links.push([node.children.map((child) => (child.type === "text" ? child.value : "")).join(""), node.url]);
    if ("children" in node) node.children.forEach(visit);
  };
  visit(parsedMarkdown(shown[0]?.messages[0] ?? ""));
  visit(parsedMarkdown((await opened())?.[0]?.details ?? ""));
  assert.deepEqual(links, [
    ["their terms", "https://compare.example/terms"],
    ["Pricing", "https://alpha.example/pricing"],
    ["Pricing", "https://beta.example/pricing"],
    ["Pricing", "https://gamma.example/pricing"],
    ["Pricing", "https://delta.example/pricing"],
  ]);
});

test("a question asked in the work turn reading the user's message speaks for it: that turn's words aren't posted, nor the no-reply notice", async () => {
  const { kit, workThreadId, chatThreadId, cards } = await chatting();
  await kit.desks.send(chatThreadId, [{ type: "text", text: "Set up a digest", mentions: [] }]);
  await settled();

  await kit.call("crew_ask_user", { question: QUESTION, options: ["09:00", "17:00"] }, workThreadId);
  await kit.idle(workThreadId, "I asked you which time suits.");
  await settled();

  assert.deepEqual(kit.desks.turns(chatThreadId).at(-1)?.messages.map(({ text }) => asShown(text)), [], "neither its last words nor the no-reply notice");
  assert.equal(cards()[0]?.status, "pending");
  kit.desks.answerCard(chatThreadId, { option: "09:00" });
  await settled();
  assert.deepEqual(kit.desks.turns(chatThreadId).at(-1)?.end, { status: "completed", error: null });
  assert.deepEqual(kit.desks.problems(), []);
});

test("a long answer recorded elsewhere is kept whole, and closes its card with its row cut to one line bb takes", async () => {
  const { kit, workThreadId, ask, turns, cards, outcome } = await chatting();
  await ask({ options: ["09:00", "17:00"] });
  const long = `Weekly, ${"and here is why. ".repeat(256)}`.trim();
  assert.ok(long.length > 4_096);

  await kit.call("crew_record_answer", { decision: d1, answer: long, source: "chat" }, workThreadId);
  await settled();

  const stored = outcome();
  assert.equal(stored?.kind === "answered" ? stored.text : null, long);
  assert.deepEqual(cards().map(({ status }) => status), ["resolved"]);
  assert.deepEqual(turns(), [ended([])], "its turn ends, and the composer is back");
  const [closed] = kit.askAnswers.answered.map(({ freeText }) => freeText ?? "");
  assert.match(closed ?? "", /^Answered elsewhere: Weekly, and here is why\. [^\n]*…$/);
  assert.ok((closed ?? "").length <= 220);
  assert.deepEqual(kit.desks.problems(), []);
});
