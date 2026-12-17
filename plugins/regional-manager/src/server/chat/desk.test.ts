import assert from "node:assert/strict";
import { test } from "node:test";
import { bbHttpError, harness, levels, newThreadRequest, settled } from "../test-harness.ts";

/**
 * Each provider's catalog in bb for these tests: Claude Code with a model that lists only Low (as
 * Haiku 4.5 does) and an alias bb shows only once selected; Codex with a second model, each of whose
 * own default is low, as bb lists Codex models.
 */
const CATALOG = [
  {
    id: "claude-code",
    available: true,
    models: [
      { model: "opus", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: levels("low", "medium", "high", "max") },
      { model: "sonnet", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: levels("low", "medium", "high") },
      { model: "haiku-old", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low") },
      { model: "edge", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "max") },
    ],
    selectedOnly: [{ model: "sonnet-alias", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: levels("low", "medium", "high") }],
  },
  {
    id: "codex",
    available: true,
    models: [
      { model: "gpt-default", isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "medium", "high", "xhigh") },
      { model: "gpt-mini", isDefault: false, defaultReasoningEffort: "low", supportedReasoningEfforts: levels("low", "medium") },
    ],
  },
];

const PROVIDERS = [
  { providerId: "claude-code", model: "opus", reasoningLevel: "max", deskId: "rm-chat-claude-code", pick: { model: "sonnet", reasoningLevel: "medium" } },
  { providerId: "codex", model: "gpt-default", reasoningLevel: "xhigh", deskId: "rm-chat-codex", pick: { model: "gpt-mini", reasoningLevel: "medium" } },
] as const;

/** A manager started on `providerId`'s `model` at `reasoningLevel`, with its chat on and idle. */
async function chatting({ providerId, model, reasoningLevel }: (typeof PROVIDERS)[number]) {
  const kit = harness();
  kit.providers.list = structuredClone(CATALOG);
  const { coordinatorId, threadId: workThreadId } = await kit.startManager("Webhooks", { verify: false, request: { ...newThreadRequest("Webhooks"), providerId, model, reasoningLevel } });
  const chatThreadId = await kit.chatOn(coordinatorId);
  /** The user sends `text` in the chat, and whatever the relay does with it has run. */
  const send = async (text: string) => {
    await kit.desks.send(chatThreadId, [{ type: "text", text, mentions: [] }]);
    await settled();
  };
  /** The work thread's turn ends, and the relay has run on it. */
  const workEnds = async () => {
    await kit.idle(workThreadId, "ok");
    await settled();
  };
  /** The model and level of the work thread's latest turn, as its provider's session records it. */
  const lastRanOn = () => kit.thread(workThreadId).ranOn.at(-1);
  return { kit, coordinatorId, workThreadId, chatThreadId, send, workEnds, lastRanOn };
}

const described = (...levels: string[]) => levels.map((level) => ({ reasoningEffort: level, description: `${level} reasoning` }));

test("each desk's picker lists only its own provider's models, its selected-only ones apart, each with its own levels from Medium up and their names; a model's default level is high where it lists high, else one it keeps (Max, not Low); a model with nothing above Low is left out", async () => {
  const kit = harness();
  kit.providers.list = structuredClone(CATALOG);

  assert.deepEqual(await kit.desks.models("rm-chat-claude-code"), {
    models: [
      { id: "opus", displayName: "opus (display)", description: "The opus model", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: described("medium", "high", "max") },
      { id: "sonnet", displayName: "sonnet (display)", description: "The sonnet model", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: described("medium", "high") },
      { id: "edge", displayName: "edge (display)", description: "The edge model", isDefault: false, defaultReasoningEffort: "max", supportedReasoningEfforts: described("max") },
    ],
    selectedOnlyModels: [{ id: "sonnet-alias", displayName: "sonnet-alias (display)", description: "The sonnet-alias model", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: described("medium", "high") }],
  });
  const codex = await kit.desks.models("rm-chat-codex");
  assert.deepEqual(
    codex.models.map(({ id, defaultReasoningEffort, supportedReasoningEfforts }) => [id, defaultReasoningEffort, supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort)]),
    [
      ["gpt-default", "high", ["medium", "high", "xhigh"]],
      ["gpt-mini", "medium", ["medium"]],
    ],
    "no Claude Code model, and no Low",
  );
});

test("a desk whose provider's models bb can't load lists none, refused with bb's reason, though bb lists the provider's fallbacks", async () => {
  const kit = harness();
  kit.providers.list = [{ ...structuredClone(CATALOG[0]), models: null, fallback: [CATALOG[0].models[0]] }, { ...structuredClone(CATALOG[1]), models: null }];

  await assert.rejects(kit.desks.models("rm-chat-claude-code"), { message: "bb can't load claude-code's models there (timeout: Timed out loading models)." }, "bb lists only opus, its fallback, which the work thread may not run");
  await assert.rejects(kit.desks.models("rm-chat-codex"), { message: "bb can't load codex's models there (auth_required)." });
});

test("a manager started on a model bb shows only once selected, an alias, gets a chat whose picker lists it and opens on it", async () => {
  const kit = harness();
  kit.providers.list = structuredClone(CATALOG);
  const { coordinatorId } = await kit.startManager("Webhooks", { verify: false, request: { ...newThreadRequest("Webhooks"), providerId: "claude-code", model: "sonnet-alias", reasoningLevel: "high" } });
  const chatThreadId = await kit.chatOn(coordinatorId);

  assert.deepEqual(kit.desks.picked(chatThreadId), { model: "sonnet-alias", reasoningLevel: "high" });
  assert.deepEqual((await kit.desks.models("rm-chat-claude-code")).selectedOnlyModels?.map(({ id }) => id), ["sonnet-alias"]);
  await kit.desks.pick(chatThreadId, { model: "sonnet-alias", reasoningLevel: "high" });
});

for (const manager of PROVIDERS) {
  test(`a ${manager.providerId} manager's new chat opens its picker on the work thread's model and level`, async () => {
    const { kit, chatThreadId } = await chatting(manager);

    assert.deepEqual(kit.desks.picked(chatThreadId), { model: manager.model, reasoningLevel: manager.reasoningLevel });
  });

  test(`a ${manager.providerId} manager's work thread moves to the chat's pick before the message reaches it: that work turn and the next wake run on the pick`, async () => {
    const { kit, workThreadId, chatThreadId, send, workEnds, lastRanOn } = await chatting(manager);
    await send("Status?");
    assert.deepEqual(lastRanOn(), { model: manager.model, reasoningLevel: manager.reasoningLevel }, "untouched, the picker keeps the work thread where it was");
    await workEnds();

    await kit.desks.pick(chatThreadId, manager.pick);
    await send("And now?");
    assert.deepEqual(lastRanOn(), manager.pick, "the turn that reads the message");
    await workEnds();
    await kit.woken(workThreadId, "[Regional Manager] 1 update.");
    assert.deepEqual(lastRanOn(), manager.pick, "the wake after it");
    assert.deepEqual(kit.desks.problems(), []);
  });
}

test("a pick the work thread can't run where it runs fails the chat's turn with bb's reason, and the work thread gets no message", async () => {
  const { kit, workThreadId, chatThreadId, send } = await chatting(PROVIDERS[0]);
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model === "opus") }]);
  const sent = kit.sent().length;

  await kit.desks.pick(chatThreadId, { model: "sonnet", reasoningLevel: "high" });
  await send("Status?");

  const why = `I couldn't pass that on to my work thread: HTTP 400: Model "sonnet" is not available in this thread's claude-code model catalog. Choose a model offered by claude-code; changing providers requires starting a new thread.`;
  const [, turn] = kit.desks.turns(chatThreadId);
  assert.deepEqual([turn?.messages.map(({ text }) => text), turn?.end], [[why], { status: "failed", error: why }], "said, as bb's failure row shows no reason");
  assert.equal(kit.sent().length, sent, "nothing sent");
  assert.equal(kit.thread(workThreadId).execution?.model, "opus");
});

test("a move bb fails, then a send bb fails, each leave the message unsent and said in the chat; sending it again moves the work thread and sends it", async () => {
  const { kit, workThreadId, chatThreadId, send, lastRanOn } = await chatting(PROVIDERS[0]);
  const sent = kit.sent().length;
  await kit.desks.pick(chatThreadId, { model: "sonnet", reasoningLevel: "medium" });

  kit.threadUpdates.failNext.push(bbHttpError(503, "model_catalog_unavailable", "Unable to load claude-code models to validate the change. Try again once the host is connected."));
  await send("Status?");
  assert.equal(kit.sent().length, sent, "a failed move sends nothing");
  assert.equal(kit.thread(workThreadId).execution?.model, "opus");

  kit.sends.failure = { threadId: workThreadId, error: bbHttpError(409, "thread_not_writable", "Thread is busy"), taken: false };
  await send("Status?");
  assert.equal(kit.thread(workThreadId).execution?.model, "sonnet", "moved, though the send failed");
  kit.sends.failure = null;

  await send("Status?");
  assert.deepEqual(lastRanOn(), { model: "sonnet", reasoningLevel: "medium" });
  assert.deepEqual(
    kit.desks.turns(chatThreadId).slice(1).map(({ end }) => end?.status ?? "working"),
    ["failed", "failed", "working"],
  );
  assert.equal(kit.sent().length, sent + 1);
});

test("a message on a model alone moves a work thread at Max to that model's level nearest Max, High, as bb reconciles a level the model doesn't list", async () => {
  const { kit, workThreadId, chatThreadId, workEnds, lastRanOn } = await chatting(PROVIDERS[0]);
  assert.equal(kit.thread(workThreadId).execution?.reasoningLevel, "max");

  await kit.desks.tell(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }], { model: "sonnet" });
  await settled();
  await workEnds();

  assert.deepEqual(lastRanOn(), { model: "sonnet", reasoningLevel: "high" }, "sonnet lists Low, Medium and High");
  assert.deepEqual(kit.desks.problems(), []);
});

test("a message on Low, as bb thread tell --model can send it, is refused with why and sends nothing: no manager runs below Medium", async () => {
  const { kit, workThreadId, chatThreadId } = await chatting(PROVIDERS[1]);
  const sent = kit.sent().length;

  await kit.desks.tell(chatThreadId, [{ type: "text", text: "Status?", mentions: [] }], { model: "gpt-default", reasoningLevel: "low" });
  await settled();

  const why = "I couldn't pass that on to my work thread: a manager doesn't run on low reasoning. Pick Medium or higher in the chat's picker.";
  const [, turn] = kit.desks.turns(chatThreadId);
  assert.deepEqual([turn?.messages.map(({ text }) => text), turn?.end], [[why], { status: "failed", error: why }]);
  assert.equal(kit.sent().length, sent);
  assert.equal(kit.thread(workThreadId).execution?.reasoningLevel, "xhigh");
});

test("a message bb refuses while the chat's turn is open is said at once, and the turn ends failed with its reason once the earlier message is answered", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds } = await chatting(PROVIDERS[0]);
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model === "opus") }]);
  await send("Status?");
  const sent = kit.sent().length;

  await kit.desks.tell(chatThreadId, [{ type: "text", text: "And BBP-3?", mentions: [] }], { model: "sonnet", reasoningLevel: "high" });
  await settled();
  assert.equal(kit.sent().length, sent, "the second message isn't sent");
  await workEnds();

  const why = `I couldn't pass that on to my work thread: HTTP 400: Model "sonnet" is not available in this thread's claude-code model catalog. Choose a model offered by claude-code; changing providers requires starting a new thread.`;
  const [, turn] = kit.desks.turns(chatThreadId);
  assert.deepEqual(
    [turn?.user, turn?.messages.map(({ text }) => text), turn?.end],
    [["Status?", "And BBP-3?"], [why, "ok"], { status: "failed", error: why }],
  );
  assert.deepEqual(kit.desks.problems(), []);
});

/**
 * The verifier's sequence on a Claude Code manager whose work thread can't run sonnet: a first
 * message; a steer on sonnet, which bb refuses; a corrected steer on opus; both answered, so the
 * chat's turn ends failed on the refused one. Each work request's texts, in the order sent.
 */
async function refusedThenCorrected() {
  const chat = await chatting(PROVIDERS[0]);
  const { kit, workThreadId, chatThreadId, send, workEnds } = chat;
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model !== "sonnet") }]);

  await send("C6: first");
  await kit.desks.tell(chatThreadId, [{ type: "text", text: "C7: refused steer", mentions: [] }, { type: "localFile", path: "/attachments/prj_1/steer.log" }], { model: "sonnet", reasoningLevel: "high" });
  await settled();
  await kit.desks.tell(chatThreadId, [{ type: "text", text: "C8: corrected steer", mentions: [] }], { model: "opus", reasoningLevel: "high" });
  await settled();
  await workEnds();
  const [corrected] = kit.queued(workThreadId);
  assert.ok(corrected !== undefined, "C8 waits behind C6's work turn");
  await kit.dispatch(corrected);
  await settled();
  await workEnds();
  assert.equal(kit.desks.turns(chatThreadId).at(-1)?.end?.status, "failed", "the turn failed on the refused steer");
  const sentToWork = () => kit.sent().flatMap(({ threadId, input }) => (threadId === workThreadId ? [input] : []));
  return { ...chat, sentToWork };
}

const C7 = [{ type: "text", text: "C7: refused steer", mentions: [] }, { type: "localFile", path: "/attachments/prj_1/steer.log" }];

for (const reload of [false, true]) {
  test(`Continue on a turn that failed on a refused steer${reload ? ", after the plugin reloads," : ""} sends exactly that message once, on the fixed pick, and never runs the corrected steer again`, async () => {
    const { kit, workThreadId, chatThreadId, sentToWork } = await refusedThenCorrected();
    const before = sentToWork().length;

    if (reload) kit.reload();
    await kit.desks.retry(chatThreadId);
    await settled();

    assert.deepEqual(sentToWork().slice(before), [C7], "C7 as the user sent it, once, and C8 never again");
    assert.deepEqual(kit.retried(), [], "no work request retried");
    assert.deepEqual(kit.thread(workThreadId).ranOn.at(-1), { model: "opus", reasoningLevel: "high" });
    assert.deepEqual(kit.desks.problems(), []);
  });
}

for (const reload of [false, true]) {
  test(`Continue after the refused steer it sent failed in its work turn${reload ? ", the plugin reloading in between," : ""} goes on with that steer, never the corrected one bb's Continue still names`, async () => {
    const { kit, workThreadId, chatThreadId, sentToWork } = await refusedThenCorrected();
    const before = sentToWork().length;
    kit.reload();
    await kit.desks.retry(chatThreadId);
    await settled();
    await kit.turnFailed(workThreadId, "Overloaded");
    await settled();
    assert.equal(kit.desks.turns(chatThreadId).at(-1)?.end?.status, "failed", "the turn failed on the steer's work turn");

    if (reload) kit.reload();
    await kit.desks.retry(chatThreadId);
    await settled();

    const texts = sentToWork().slice(before).map((input) => input.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""));
    assert.ok(!texts.includes("C8: corrected steer"), "C8, answered long ago, never again");
    // why two ways: with the relay's memory, bb retries the steer's failed work turn; after a reload, which forgets that turn, the steer is sent again as written.
    assert.deepEqual([texts, kit.retried().length], reload ? [["C7: refused steer", "C7: refused steer"], 0] : [["C7: refused steer"], 1]);
    assert.deepEqual(kit.desks.problems(), []);
  });
}

test("Continue on a turn that failed on a refused steer bb refuses to read back sends nothing, and says so in the chat", async () => {
  const { kit, chatThreadId, sentToWork } = await refusedThenCorrected();
  const before = sentToWork().length;
  kit.reload();
  const chatRequests = kit.turnEvents.reads.length;

  // why the third read: the first reads the Continue's own request, the next ones read back from it, C8, then the refused steer.
  kit.turnEvents.failNext.push(null, null, bbHttpError(413, "event_data_too_large", "Event data too large"));
  await kit.desks.retry(chatThreadId);
  await settled();

  assert.equal(kit.turnEvents.reads.length - chatRequests, 3, "it read the refused steer, and failed there");
  assert.equal(sentToWork().length, before, "nothing sent");
  const last = kit.desks.turns(chatThreadId).at(-1);
  assert.deepEqual(
    [last?.messages.map(({ text }) => text), last?.end],
    [["I couldn't read back the message that failed, so I sent nothing to my work thread: HTTP 413: Event data too large. Send it again to pass it on."], { status: "completed", error: null }],
  );
  assert.deepEqual(kit.desks.problems(), []);
});

test("Continue on a message refused for its model keeps that model, as bb's Continue does, so it is refused again; sent again on a new pick, it is passed on", async () => {
  const { kit, workThreadId, chatThreadId, send } = await chatting(PROVIDERS[0]);
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model !== "sonnet") }]);
  const sent = kit.sent().length;
  await kit.desks.pick(chatThreadId, { model: "sonnet", reasoningLevel: "high" });
  await send("Status?");

  await kit.desks.pick(chatThreadId, { model: "opus", reasoningLevel: "high" });
  await kit.desks.retry(chatThreadId);
  await settled();
  assert.equal(kit.sent().length, sent, "Continue went on sonnet, refused again");
  assert.match(kit.desks.turns(chatThreadId).at(-1)?.messages.at(-1)?.text ?? "", /Model "sonnet" is not available/);

  await send("Status?");
  assert.equal(kit.sent().length, sent + 1);
  assert.deepEqual(kit.thread(workThreadId).execution?.model, "opus");
});

test("a chat turned off, then on again, after a refused message is forgotten: the tick never settles the closed chat for the new one, which holds no refusal", async () => {
  const { kit, coordinatorId, workThreadId, chatThreadId: closed } = await refusedThenCorrected();

  await kit.rpc.setChat({ coordinatorId, on: false });
  await kit.rpc.setChat({ coordinatorId, on: true });
  kit.threadReads.byThread.set(workThreadId, new Error("bb is unreachable"));
  await kit.tick();

  assert.deepEqual(kit.warnings().filter((warning) => warning.includes(closed)), [], "the closed chat isn't settled");
  assert.equal(kit.store.chatRefusal(coordinatorId), null, "the new chat holds no refusal");
});

test("Continue on a turn that failed on a refused steer bb no longer lists sends nothing, and says so in the chat", async () => {
  const { kit, chatThreadId, sentToWork } = await refusedThenCorrected();
  const before = sentToWork().length;

  kit.reload();
  kit.forgetRequest(chatThreadId, (input) => input.some((part) => part.type === "text" && part.text === "C7: refused steer"));
  await kit.desks.retry(chatThreadId);
  await settled();

  assert.equal(sentToWork().length, before, "nothing sent: neither C7 nor C8");
  const last = kit.desks.turns(chatThreadId).at(-1);
  assert.deepEqual(
    [last?.messages.map(({ text }) => text), last?.end],
    [["I can't find the message that failed any more, so I sent nothing to my work thread. Send it again to pass it on."], { status: "completed", error: null }],
  );
  assert.deepEqual(kit.desks.problems(), []);
});
