import assert from "node:assert/strict";
import { test } from "node:test";
import type { Nodes } from "mdast";
import { idsOfDirective, type NoteId } from "../../../model/chat/note.ts";
import { decisionIdSchema } from "../../../model/decision.ts";
import { parsedMarkdown } from "../../../model/markdown.ts";
import { coordinating, doorbellOf, isRefusal, ISSUE, settled, textOf } from "../../test-harness.ts";
import { asShown, type ShownTurn } from "../fake-desk.ts";

// A question on no issue, asked by a manager with a chat: the card bb shows there, its answer, and
// what becomes of it as the user stops it, the manager settles it elsewhere, or the plugin reloads.
// bb's side is the fake desk, as strict as bb 0.52 measured live (fake-desk.ts).

const QUESTION = "Digest at 09:00 or 17:00?";
const CONTEXT = "You asked for a daily digest of the crew's work.";
const d1 = decisionIdSchema.parse("d1");
const d2 = decisionIdSchema.parse("d2");

/** A started manager with its chat on, idle, and what a test drives and reads of it. */
async function chatting() {
  const { kit, threadId: workThreadId, coordinatorId } = await coordinating({ verify: false });
  const chatThreadId = await kit.chatOn(coordinatorId);
  /** crew_ask_user from the work thread, its card shown as far as the plugin goes on its own. */
  const ask = async (args: Record<string, unknown>) => {
    const result = await kit.call("crew_ask_user", { question: QUESTION, ...args }, workThreadId);
    await settled();
    return result;
  };
  /** The chat's turns after its first, which only says it opened: who opened each, its messages' text, and its end. */
  const turns = () => kit.desks.turns(chatThreadId).slice(1).map(({ by, user, messages, end }: ShownTurn) => ({ by, user, messages: messages.map(({ text }) => asShown(text)), end }));
  /** The chat's cards as bb keeps them: each one's status, question and options. */
  const cards = () =>
    kit.thread(chatThreadId).asks.map(({ status, payload }) => ({ status, ...(payload.kind === "user_question" ? { question: payload.questions[0]?.prompt, options: payload.questions[0]?.options?.map(({ label, description }) => [label, description ?? null]) } : {}) }));
  const outcome = (id = d1) => kit.store.decision(id)?.outcome ?? null;
  /** What the chat's last message's Details row opens to. */
  const opened = async () => {
    const read = await kit.rpc.chatNotes({ ids: await idsShown(turns) });
    return read?.message.kind === "note" ? [read.message.note] : read?.message.rows.map(({ latest }) => latest);
  };
  return { kit, coordinatorId, workThreadId, chatThreadId, ask, turns, cards, outcome, opened };
}

/** The note ids the chat's last message names in its Details row. */
const idsShown = async (turns: () => { messages: string[] }[]): Promise<NoteId[]> => idsOfDirective(/::rm-notes\{ids="([^"]+)"\}/.exec(turns().at(-1)?.messages.at(-1) ?? "")?.[1]);

const open = (messages: string[]) => ({ by: "desk", user: [], messages, end: null });
/** The turns, each message by its first paragraph: a note's summary, without the directive line news always carries. */
const leads = (turns: { messages: string[] }[]) => turns.map((turn) => ({ ...turn, messages: turn.messages.map((text) => text.split("\n\n")[0]) }));
const ended = (messages: string[], status: "completed" | "interrupted" = "completed") => ({ by: "desk", user: [], messages, end: { status, error: null } });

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
  kit.clock.now += 60_000;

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

test("a wake while the manager's card waits runs at once, and its news goes out above the card at once, each update a message in the turn the card holds open, with a push of its own, as that turn doesn't end", async () => {
  const { kit, workThreadId, chatThreadId, ask, turns, cards } = await chatting();
  await kit.readChat(chatThreadId);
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
  assert.equal(idsOfDirective(/ids="([^"]+)"/.exec(turns()[0]?.messages[1] ?? "")?.[1]).length, 1, "the second update alone");
  assert.deepEqual(kit.pushes().map(({ body, threadId }) => [body, threadId]), [["BBP-4 merged.", chatThreadId], ["BBP-5's CI failed twice.", chatThreadId]], "bb pushes a turn as it ends, and this one doesn't: each update gets a push of its own");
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
  kit.clock.now += 60_000;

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
