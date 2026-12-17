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
  return { kit, workThreadId, chatThreadId, send, workEnds, lastRanOn };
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

test("Continue on a turn that failed on a refused steer sends exactly that message once, on the fixed pick, and never runs the corrected steer again", async () => {
  const { kit, workThreadId, chatThreadId, send, workEnds } = await chatting(PROVIDERS[0]);
  const { environmentId } = kit.thread(workThreadId);
  assert.ok(environmentId !== null);
  kit.providers.inEnvironment.set(environmentId, [{ ...CATALOG[0], models: CATALOG[0].models.filter(({ model }) => model !== "sonnet") }]);
  const said = (text: string) => [{ type: "text" as const, text, mentions: [] }];
  const sentTexts = () => kit.sent().flatMap(({ threadId, input }) => (threadId === workThreadId ? input.flatMap((part) => (part.type === "text" ? [part.text] : [])) : []));

  await send("C6: first");
  await kit.desks.tell(chatThreadId, said("C7: refused steer"), { model: "sonnet", reasoningLevel: "high" });
  await settled();
  await kit.desks.tell(chatThreadId, said("C8: corrected steer"), { model: "opus", reasoningLevel: "high" });
  await settled();
  await workEnds();
  const [corrected] = kit.queued(workThreadId);
  assert.ok(corrected !== undefined, "C8 waits behind C6's work turn");
  await kit.dispatch(corrected);
  await settled();
  await workEnds();
  assert.equal(kit.desks.turns(chatThreadId).at(-1)?.end?.status, "failed", "the turn failed on the refused steer");

  await kit.desks.retry(chatThreadId);
  await settled();

  assert.deepEqual(sentTexts().filter((text) => text.startsWith("C")), ["C6: first", "C8: corrected steer", "C7: refused steer"], "C7 once, after C8, and C8 never again");
  assert.deepEqual(kit.retried(), [], "no work request retried");
  assert.deepEqual(kit.thread(workThreadId).ranOn.at(-1), { model: "opus", reasoningLevel: "high" });
  assert.deepEqual(kit.desks.problems(), []);
});
