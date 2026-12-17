import assert from "node:assert/strict";
import { test } from "node:test";
import { bbHttpError, harness, levels, newThreadRequest, settled } from "../test-harness.ts";

/** Each provider's catalog in bb for these tests: Codex with a second model, each of whose own default is low, as bb lists Codex models. */
const CATALOG = [
  {
    id: "claude-code",
    available: true,
    models: [
      { model: "opus", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: levels("low", "medium", "high", "max") },
      { model: "sonnet", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: levels("low", "medium", "high") },
    ],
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

test("each desk's picker lists only its own provider's models, with each model's own levels and their names; a model's default level is high where it lists high, so a Codex model never defaults to low", async () => {
  const kit = harness();
  kit.providers.list = structuredClone(CATALOG);

  assert.deepEqual(await kit.desks.models("rm-chat-claude-code"), [
    { id: "opus", displayName: "opus (display)", description: "The opus model", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high", "max"].map((level) => ({ reasoningEffort: level, description: `${level} reasoning` })) },
    { id: "sonnet", displayName: "sonnet (display)", description: "The sonnet model", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high"].map((level) => ({ reasoningEffort: level, description: `${level} reasoning` })) },
  ]);
  assert.deepEqual(
    (await kit.desks.models("rm-chat-codex")).map(({ id, defaultReasoningEffort }) => [id, defaultReasoningEffort]),
    [
      ["gpt-default", "high"],
      ["gpt-mini", "medium"],
    ],
    "no Claude Code model, and no default of low",
  );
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
